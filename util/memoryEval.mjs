#!/usr/bin/env node
// Measures Structured Memory over the deterministic fixture chats and prints the figures as Markdown
// tables, with the raw values as JSON on request. Plain Node over the TypeScript fixtures under
// `server/src/tests/fixtures/memory/structured/` (type stripping), no Vitest, no package script.
//
//   node util/memoryEval.mjs [--lang ko,en] [--turns 100,1000] [--seed N] [--dir path]
//                            [--section eval,ledger,send,checkpoint,estimate,health,rate,cache,lore]
//                            [--json file] [--export dir] [--repeat N] [--max-context N]
//                            [--memory-max N] [--replay-start N] [--replay-turns N]
//                            [--lore-scenarios sessions,long,sessions-nomem,long-nomem,heavy,heavy-nomem,edits,
//                                              long-deep,long-nomem-deep]
//                            [--lore-description N]
//
// Every section states its conditions. `rate` takes 65 s of real time per case and runs only when
// asked for, and so do `cache` and `lore`, the prompt-cache replays. The run fails with a non-zero
// exit on a window that did not record, a probe label that resolves to no record, or a scripted
// request the story did not expect; nothing is caught and shown as a number. The writer here is
// scripted and the embedding is lexical: the figures test the read path over known-good records and
// say nothing of a model's recall.

import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import {
    MEMORY_CALL_OVERHEAD_TOKENS,
    isWriterRun,
    MEMORY_HEALTH_ROUND_BYTES,
    MEMORY_MANIFEST_LANES,
    STRUCTURED_MEMORY_LANE_SHARES,
} from "../shared/structuredMemory.ts";
import { createTokenizers, TOKENIZER_FAMILIES } from "../server/src/prompt/tokenizers/index.ts";
import { memoryWorkCost } from "../server/src/prompt/memory/structured/rebuild.ts";
import { RETRIEVAL_LIMITS } from "../server/src/prompt/memory/structured/retrieve.ts";
import { generateStory, MIN_STORY_TURNS, storySizes } from "../server/src/tests/fixtures/memory/structured/story.ts";
import { SUMMARY_SHARE } from "../server/src/tests/fixtures/memory/structured/scriptedWriter.ts";
import {
    CHARACTER_ID,
    CHAT_ID,
    createFixture,
    longestStall,
    storyChatFile,
    storyProbesFile,
    timeAddText,
} from "../server/src/tests/fixtures/memory/structured/harness.ts";
import {
    analysisOverhead,
    median,
    scoreProbe,
    sendLedger,
    summarizeScores,
    writerLedger,
} from "../server/src/tests/fixtures/memory/structured/evaluate.ts";
import { formatUsd } from "../shared/llm/pricing.ts";
import { runCacheReplay } from "../server/src/tests/fixtures/memory/structured/cacheReplay.ts";
import {
    generateStoryDescription,
    measureLoreDemand,
    runLoreReplay,
} from "../server/src/tests/fixtures/memory/structured/loreReplay.ts";
import {
    createHealthStore,
    fileSystemOf,
    replayCheckpointPages,
    runPromptBytes,
    runRateCase,
    sqliteModes,
    timeCacheReads,
    timeHealth,
    writeSyntheticRuns,
} from "../server/src/tests/fixtures/memory/structured/measure.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FIXTURES = path.join(ROOT, "server/src/tests/fixtures/memory/structured");
const SECTIONS = ["eval", "ledger", "send", "checkpoint", "estimate", "health", "rate", "cache", "lore"];
/** The sections that run only when asked for. */
const OPT_IN_SECTIONS = ["rate", "cache", "lore"];
/**
 * The `lore` section's replays. `session`: ten turns 30 s apart, then a pause of ten minutes, which is
 * longer than the five-minute cache lifetime; otherwise every turn comes 30 s after the last. `memory`:
 * Structured Memory on. `heavy`: a lore budget that is short on about three turns of four. `edits`: the
 * comment of one always-active entry is edited before two turns, with its text left as it is.
 * `scanDepth`: how many of the latest messages lore keys are searched in, in place of the default 5; a
 * deeper scan keeps a keyword entry active for more turns after its name was last said.
 */
const LORE_SCENARIOS = {
    sessions: { session: true, memory: true },
    long: { memory: true },
    "sessions-nomem": { session: true, memory: false },
    "long-nomem": { memory: false },
    heavy: { memory: true, heavy: true },
    "heavy-nomem": { memory: false, heavy: true },
    edits: { memory: false, edits: true },
    "long-deep": { memory: true, scanDepth: 20 },
    "long-nomem-deep": { memory: false, scanDepth: 20 },
};
const LORE_SESSION = { turns: 10, pauseMs: 10 * 60 * 1000 };
const LORE_TURN_INTERVAL_MS = 30_000;
/** Every scenario replays these side by side: the three modes, and Snapshot rebuilding for cost alone. */
const LORE_LANES = [
    { name: "off", mode: "off" },
    { name: "split", mode: "split" },
    { name: "snapshot", mode: "snapshot" },
    { name: "snapshot, rebuild every 10", mode: "snapshot", forcedRebuildEvery: 10 },
    { name: "snapshot, rebuild every 25", mode: "snapshot", forcedRebuildEvery: 25 },
];
const FAMILIES = ["o200k_base", "cl100k_base", "claude"];
const CACHE_SIZES = [1000, 2000, 4000, 8000];
const SYNTHETIC_RUNS = { runs: 2000, inputBytes: 32 * 1024 };
const HEALTH_SHAPES = [
    { chats: 1, events: 1000, runs: 0, bodyBytes: 200 },
    { chats: 1, events: 5000, runs: 0, bodyBytes: 200 },
    { chats: 1, events: 20000, runs: 0, bodyBytes: 200 },
    { chats: 1, events: 5000, runs: 0, bodyBytes: 4000 },
    { chats: 1, events: 0, runs: 1000, bodyBytes: 200 },
    { chats: 1, events: 0, runs: 5000, bodyBytes: 200 },
    { chats: 1, events: 0, runs: 20000, bodyBytes: 200 },
    { chats: 64, events: 1000, runs: 0, bodyBytes: 200 },
    { chats: 64, events: 5000, runs: 5000, bodyBytes: 200 },
];
/** A health store whose setup takes longer than this is said so in the output. */
const HEALTH_SETUP_NOTICE_MS = 60_000;
const RATE_SECONDS = 65;
const RATE_CASES = [
    { name: "60 chats, loopback", chats: 60, callDelayMs: 0, loadBefore: false, neighbour: false },
    { name: "70 chats, loopback", chats: 70, callDelayMs: 0, loadBefore: false, neighbour: false },
    { name: "200 chats, loopback", chats: 200, callDelayMs: 0, loadBefore: false, neighbour: false },
    { name: "200 chats, 40 ms per call", chats: 200, callDelayMs: 40, loadBefore: false, neighbour: false },
    { name: "200 chats, a read before each revision", chats: 200, callDelayMs: 0, loadBefore: true, neighbour: false },
    { name: "60 chats with a neighbour route", chats: 60, callDelayMs: 0, loadBefore: false, neighbour: true },
];

const { values: args } = parseArgs({
    options: {
        lang: { type: "string", default: "ko,en" },
        turns: { type: "string", default: "100,1000" },
        seed: { type: "string", default: "1" },
        dir: { type: "string" },
        section: { type: "string", default: SECTIONS.filter((name) => !OPT_IN_SECTIONS.includes(name)).join(",") },
        json: { type: "string" },
        export: { type: "string" },
        repeat: { type: "string", default: "7" },
        "max-context": { type: "string", default: "16384" },
        "memory-max": { type: "string" },
        "replay-start": { type: "string" },
        "replay-turns": { type: "string" },
        "lore-scenarios": { type: "string", default: Object.keys(LORE_SCENARIOS).join(",") },
        "lore-description": { type: "string", default: "1500" },
    },
});
const languages = args.lang.split(",").filter(Boolean);
const turnCounts = args.turns.split(",").filter(Boolean).map(Number);
const seed = Number(args.seed);
const repeats = Number(args.repeat);
if (!Number.isSafeInteger(repeats) || repeats < 1) {
    throw new Error("--repeat must be a positive safe integer");
}
const hasExplicitMaxContext = process.argv.some((arg) => arg === "--max-context" || arg.startsWith("--max-context="));
const maxContext = Number(args["max-context"]);
const memoryMaxTokens = args["memory-max"] !== undefined ? Number(args["memory-max"]) : undefined;
if (memoryMaxTokens !== undefined && (!Number.isSafeInteger(memoryMaxTokens) || memoryMaxTokens < 1)) {
    throw new Error("--memory-max must be a positive safe integer");
}
const replayStartTurn = args["replay-start"] !== undefined ? Number(args["replay-start"]) : undefined;
if (replayStartTurn !== undefined && (!Number.isSafeInteger(replayStartTurn) || replayStartTurn < 1)) {
    throw new Error("--replay-start must be a positive safe integer");
}
const replayTurnsCount = args["replay-turns"] !== undefined ? Number(args["replay-turns"]) : undefined;
if (replayTurnsCount !== undefined && (!Number.isSafeInteger(replayTurnsCount) || replayTurnsCount < 1)) {
    throw new Error("--replay-turns must be a positive safe integer");
}
const dir = args.dir ?? os.tmpdir();
const sections = new Set(args.section.split(",").filter(Boolean));
for (const section of sections) {
    if (!SECTIONS.includes(section)) {
        throw new Error(`Unknown section ${section}; the sections are ${SECTIONS.join(", ")}`);
    }
}
const loreScenarios = args["lore-scenarios"].split(",").filter(Boolean);
for (const scenario of loreScenarios) {
    if (!(scenario in LORE_SCENARIOS)) {
        throw new Error(
            `Unknown lore scenario ${scenario}; the scenarios are ${Object.keys(LORE_SCENARIOS).join(", ")}`,
        );
    }
}
// The approximate size in tokens of the character description every lore scenario replays with; 0: none.
const loreDescriptionTokens = Number(args["lore-description"]);
if (!Number.isSafeInteger(loreDescriptionTokens) || loreDescriptionTokens < 0) {
    throw new Error("--lore-description must be a non-negative safe integer");
}
for (const family of FAMILIES) {
    if (!TOKENIZER_FAMILIES.includes(family)) {
        throw new Error(`Unknown tokenizer family ${family}`);
    }
}

const out = [];
const print = (line = "") => {
    out.push(line);
    console.log(line);
};
const fmt = (value) =>
    typeof value === "number" ? (Number.isInteger(value) ? String(value) : value.toFixed(2)) : String(value ?? "");
const table = (headers, rows) => {
    print(`| ${headers.join(" | ")} |`);
    print(`| ${headers.map(() => "---").join(" | ")} |`);
    for (const row of rows) {
        print(`| ${row.map(fmt).join(" | ")} |`);
    }
    print();
};
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const conditions = {
    node: process.versions.node,
    sqlite: process.versions.sqlite,
    tokenizers: FAMILIES,
    fileSystem: fileSystemOf(dir),
    dir,
    repeats,
    seed,
    maxContext,
    platform: `${os.platform()} ${os.release()} ${os.arch()}`,
};
const printConditions = (extra = {}) => {
    const all = { ...conditions, ...extra };
    print(
        `Conditions: Node ${all.node}, SQLite ${all.sqlite}, tokenizers ${all.tokenizers.join("/")}, ` +
            `temp dir on ${all.fileSystem}, ${all.repeats} repeats, seed ${all.seed}` +
            Object.entries(extra)
                .filter(([key]) => key !== "repeats")
                .map(([key, value]) => `, ${key} ${value}`)
                .join(""),
    );
    print();
};

const tokenizers = createTokenizers({ rootDir: ROOT });
const counter = (family) => (text) => tokenizers.count(family, text);
const result = { conditions, sources: {}, fixtures: {} };
const started = performance.now();

try {
    // --- sizes of the source ---
    for (const name of [
        "story.ts",
        "scriptedWriter.ts",
        "harness.ts",
        "evaluate.ts",
        "measure.ts",
        "cacheDiagnostics.ts",
        "cacheReplay.ts",
        "loreReplay.ts",
        "README.md",
    ]) {
        result.sources[name] = statSync(path.join(FIXTURES, name)).size;
    }
    result.sources["util/memoryEval.mjs"] = statSync(fileURLToPath(import.meta.url)).size;
    print(`# Structured Memory evaluation`);
    print();
    print(
        `Source bytes: ${Object.entries(result.sources)
            .map(([name, bytes]) => `${name} ${bytes}`)
            .join(", ")}.`,
    );
    print();

    // --- the export ---
    if (args.export) {
        mkdirSync(args.export, { recursive: true });
        for (const language of languages) {
            for (const turns of turnCounts) {
                const story = generateStory({ language, turns, seed });
                const stem = path.join(args.export, `${language}-${turns}`);
                writeFileSync(`${stem}-chat.json`, JSON.stringify(storyChatFile(story)));
                writeFileSync(`${stem}-probes.json`, JSON.stringify(storyProbesFile(story), null, 2));
                print(`Exported ${stem}-chat.json and ${stem}-probes.json.`);
            }
        }
        print();
    }

    const fixtureSections = ["eval", "ledger", "send", "checkpoint", "estimate"];
    if (fixtureSections.some((section) => sections.has(section))) {
        for (const language of languages) {
            for (const turns of turnCounts) {
                await runFixture(language, turns);
            }
        }
    }
    if (sections.has("send")) {
        await runCacheReads();
    }
    if (sections.has("checkpoint")) {
        await runSyntheticCheckpoint();
    }
    if (sections.has("health")) {
        await runHealth();
    }
    if (sections.has("rate")) {
        await runRate();
    }
    if (sections.has("cache")) {
        await runCache();
    }
    if (sections.has("lore")) {
        await runLore();
    }
    print(`Done in ${seconds(performance.now() - started)}.`);
    if (args.json) {
        writeFileSync(args.json, JSON.stringify(result, null, 2));
        print(`Raw values written to ${args.json}.`);
    }
} finally {
    await tokenizers.dispose();
}

// ---------------------------------------------------------------------------------------------

async function runFixture(language, turns) {
    const key = `${language}-${turns}`;
    const story = generateStory({ language, turns, seed });
    const sizes = storySizes(story);
    const entry = (result.fixtures[key] = { language, turns, seed, sizes });
    print(`## Fixture ${key}`);
    print();
    print(
        `Generated: ${sizes.messages} messages, ${sizes.messageBytes} bytes of message text, ` +
            `${sizes.jsonBytes} bytes as JSON. Cast ${story.cast.join(", ")}; final stage ${story.finalStage.join(", ")}.`,
    );
    print();
    const fixture = createFixture({ story, algorithm: "structuredMemory", dir, tokenizers, maxContext });
    try {
        const estimate = sections.has("estimate")
            ? await memoryWorkCost(
                  fixture.store,
                  { chaId: CHARACTER_ID, chatId: CHAT_ID },
                  { mode: "rebuild", turns: 1 },
              )
            : null;
        const rebuildStart = performance.now();
        const rebuilt = await fixture.rebuild();
        const rebuildMs = performance.now() - rebuildStart;
        const byKind = {};
        for (const call of fixture.calls) {
            byKind[call.kind] = (byKind[call.kind] ?? 0) + 1;
        }
        const records = fixture.records();
        const receipts = { warnings: {}, unverified: {}, refused: {}, notRecorded: 0 };
        for (const row of records.runs.filter(isWriterRun)) {
            const run = fixture.store.memory.readRecord(CHARACTER_ID, CHAT_ID, "runs", row.id).data;
            if (run.result !== "recorded") {
                receipts.notRecorded++;
            }
            for (const warning of run.receipt?.warnings ?? []) {
                receipts.warnings[warning.kind] = (receipts.warnings[warning.kind] ?? 0) + 1;
            }
            for (const item of run.receipt?.unverified ?? []) {
                receipts.unverified[item.reason] = (receipts.unverified[item.reason] ?? 0) + 1;
            }
            for (const item of run.receipt?.refused ?? []) {
                receipts.refused[item.refusal] = (receipts.refused[item.refusal] ?? 0) + 1;
            }
        }
        if (receipts.notRecorded > 0) {
            throw new Error(`${receipts.notRecorded} runs of ${key} did not record`);
        }
        entry.rebuild = {
            windows: rebuilt.windows,
            tasks: rebuilt.tasks,
            ms: rebuildMs,
            calls: byKind,
            unresolvedThreadCloses: fixture.scripted.unresolvedCloses,
            embeddingRequests: fixture.embeddings.requests,
            embeddedTexts: fixture.embeddings.texts,
            records: {
                events: records.events.length,
                pages: records.pages.length,
                threads: records.threads.length,
                runs: records.runs.length,
            },
            receipts,
        };
        print(
            `Rebuild: ${rebuilt.windows} windows in ${rebuilt.tasks} tasks, ${seconds(rebuildMs)}; calls ` +
                `${Object.entries(byKind)
                    .map(([kind, count]) => `${kind} ${count}`)
                    .join(", ")}; records ${records.events.length} events, ${records.pages.length} pages, ` +
                `${records.threads.length} threads; receipt warnings ${JSON.stringify(receipts.warnings)}, ` +
                `unverified ${JSON.stringify(receipts.unverified)}, refused ${JSON.stringify(receipts.refused)}.`,
        );
        print();

        if (sections.has("estimate")) {
            await runEstimate(fixture, story, estimate, entry);
        }

        // The probes: setups first, then every send, each over the same records.
        const sends = [];
        if (sections.has("eval") || sections.has("ledger")) {
            for (const probe of story.probes) {
                if (probe.setup) {
                    fixture.applySetup(probe.setup);
                }
            }
            for (const probe of story.probes) {
                sends.push({ probe, send: await fixture.send(probe.query, { diagnostics: sections.has("eval") }) });
            }
        }
        if (sections.has("eval")) {
            runEval(fixture, story, sends, entry);
        }
        if (sections.has("ledger")) {
            await runLedger(fixture, story, sends, entry);
        }
        if (sections.has("send")) {
            await runSendTiming(fixture, story, entry);
        }
        if (sections.has("checkpoint")) {
            runFixtureCheckpoint(fixture, entry);
        }
    } finally {
        await fixture.dispose();
    }
}

function runEval(fixture, story, sends, entry) {
    const records = fixture.records();
    const scores = sends.map(({ probe, send }) => scoreProbe(probe, send, records));
    const summary = summarizeScores(scores);
    const selectedLanes = sends.map(({ send }) => {
        const counts = new Map();
        for (const { lane, reason } of send.items) {
            const label = lane === "flow" ? `${lane} ${reason}` : lane;
            counts.set(label, (counts.get(label) ?? 0) + 1);
        }
        return [...counts].map(([label, count]) => `${label} ${count}`).join(", ");
    });
    entry.eval = { scores, summary };
    print(`### eval: capture and exclusion over the manifest`);
    print();
    printConditions();
    table(
        [
            "probe",
            "kind",
            "pass",
            "needed found",
            "needed beyond titles",
            "forbidden leaked",
            "distractors selected",
            "events lane",
            "best lexical cosine",
            "lanes selected",
        ],
        scores.map((score, index) => [
            score.id,
            score.kind,
            score.pass === undefined ? "n/a" : score.pass ? "yes" : "no",
            `${score.needed.filter(({ found }) => found).length}/${score.needed.length}`,
            `${score.needed.filter(({ contentFound }) => contentFound).length}/${score.needed.length}`,
            `${score.forbidden.filter(({ leaked }) => leaked).length}/${score.forbidden.length}`,
            `${score.distractors.filter(({ selected }) => selected).length}/${score.distractors.length}`,
            score.eventsOpen === undefined
                ? ""
                : `${score.eventsOpen ? "open" : "closed"} ${(score.eventReasons ?? []).join("/")}`,
            score.bestSimilarity === undefined ? "" : score.bestSimilarity.toFixed(2),
            selectedLanes[index],
        ]),
    );
    const boundary = scores.find((score) => score.boundary);
    if (boundary) {
        const { lineFound, inUnaware, elsewhere } = boundary.boundary;
        print(
            `Knowledge boundary: page line ${lineFound ? "found" : "missing"}, fact ${inUnaware ? "inside" : "not inside"} ` +
                `"does not know", ${elsewhere ? "also stated elsewhere on the line" : "stated nowhere else on the line"}.`,
        );
        print();
    }
    table(
        [
            "kind",
            "probes",
            "capture",
            "capture beyond titles",
            "exclusion",
            "all parts present",
            "boundary held",
            "distractors selected",
        ],
        summary.map((row) => [
            row.kind,
            row.probes,
            `${row.capture.found}/${row.capture.total}`,
            `${row.contentCapture.found}/${row.contentCapture.total}`,
            `${row.exclusion.absent}/${row.exclusion.total}`,
            `${row.allParts.present}/${row.allParts.total}`,
            `${row.boundary.held}/${row.boundary.total}`,
            `${row.distractors.selected}/${row.distractors.total}`,
        ]),
    );
}

async function runLedger(fixture, story, sends, entry) {
    print(`### ledger: tokens per chat, structured memory beside HypaV3`);
    print();
    printConditions({ maxContext: fixture.maxContext, maxResponse: fixture.maxResponse });
    const structured = { writer: {}, sends: {} };
    for (const family of FAMILIES) {
        structured.writer[family] = await writerLedger(fixture.calls, counter(family));
        structured.sends[family] = [];
        for (const { probe, send } of sends) {
            structured.sends[family].push({ probe: probe.id, ...(await sendLedger(send, counter(family))) });
        }
    }
    const hypa = createFixture({
        story,
        algorithm: "hypaV3",
        dir,
        tokenizers,
        maxContext: fixture.maxContext,
        maxResponse: fixture.maxResponse,
    });
    let hypaSide;
    try {
        const summarizeStart = performance.now();
        const summarized = await hypa.summarize();
        hypaSide = {
            handOffs: summarized.handOffs,
            stopReason: summarized.stopReason,
            ms: performance.now() - summarizeStart,
            summaries: hypa.calls.length,
            writer: {},
            sends: {},
        };
        for (const family of FAMILIES) {
            hypaSide.writer[family] = await writerLedger(hypa.calls, counter(family));
            hypaSide.sends[family] = [];
            for (const { probe } of sends) {
                const send = await hypa.send(probe.query);
                hypaSide.sends[family].push({ probe: probe.id, ...(await sendLedger(send, counter(family))) });
            }
        }
    } finally {
        await hypa.dispose();
    }
    entry.ledger = { structured, hypaV3: hypaSide };
    const row = (label, totals) => [
        label,
        totals.calls,
        totals.inputTokens,
        totals.outputTokens,
        totals.inputChars,
        totals.outputChars,
    ];
    for (const family of FAMILIES) {
        print(`Writer calls, ${family}:`);
        print();
        const w = structured.writer[family];
        const h = hypaSide.writer[family];
        table(
            ["call", "calls", "input tokens", "output tokens", "input chars", "output chars"],
            [
                row("structured analysis", w.analysis),
                row("structured patch", w.patch),
                row("structured compaction", w.compaction),
                row("structured total", {
                    calls: w.analysis.calls + w.patch.calls + w.compaction.calls,
                    inputTokens: w.analysis.inputTokens + w.patch.inputTokens + w.compaction.inputTokens,
                    outputTokens: w.analysis.outputTokens + w.patch.outputTokens + w.compaction.outputTokens,
                    inputChars: w.analysis.inputChars + w.patch.inputChars + w.compaction.inputChars,
                    outputChars: w.analysis.outputChars + w.patch.outputChars + w.compaction.outputChars,
                }),
                row("HypaV3 summary", h.summary),
            ],
        );
        const med = (list, field) => median(list.map((item) => item[field]));
        print(`Per send (median over ${sends.length} probe sends), ${family}:`);
        print();
        table(
            ["algorithm", "card tokens", "raw history tokens", "raw entries"],
            [
                [
                    "structured memory",
                    med(structured.sends[family], "cardTokens"),
                    med(structured.sends[family], "rawTokens"),
                    med(structured.sends[family], "rawEntries"),
                ],
                [
                    "HypaV3",
                    med(hypaSide.sends[family], "cardTokens"),
                    med(hypaSide.sends[family], "rawTokens"),
                    med(hypaSide.sends[family], "rawEntries"),
                ],
            ],
        );
    }
    print(
        `HypaV3 side: ${hypaSide.handOffs} hand-offs, stopped ${hypaSide.stopReason}, ${hypaSide.summaries} summaries ` +
            `in ${seconds(hypaSide.ms)}; summaries are a fixed ${SUMMARY_SHARE} share of their window's text. A token-shape ledger, not a capture comparison.`,
    );
    print();
    await runBudgetLedger(fixture, sends, entry);
}

async function runBudgetLedger(fixture, sends, entry) {
    const cases = [
        { budget: "16384 context × 0.2", maxContext: 16384, settings: { budgetMode: "ratio", memoryTokensRatio: 0.2 } },
        { budget: "32768 context × 0.2", maxContext: 32768, settings: { budgetMode: "ratio", memoryTokensRatio: 0.2 } },
        {
            budget: "50000 tokens",
            maxContext: 131072,
            settings: {
                budgetMode: "tokens",
                memoryBudgetTokens: 50000,
                lookaheadHeadroomTokens: 0,
                extraSummarizationTokens: 0,
            },
        },
    ];
    const settingsByName = {
        timeline: { laneSplit: "auto" },
        before: {
            laneSplit: "manual",
            laneTargets: { flow: 0, pages: 2000, events: 1500, evidence: 700, threads: 300 },
        },
    };
    const budgets = (entry.ledger.budgets = []);
    for (const budget of cases) {
        const variants = [];
        for (const [setting, structured] of Object.entries(settingsByName)) {
            const settings = { ...budget.settings, structured };
            const measurements = [];
            for (const { probe } of sends) {
                const send = await fixture.send(probe.query, {
                    diagnostics: true,
                    maxContext: budget.maxContext,
                    settings,
                });
                const cardTokens = {};
                for (const family of ["claude", "o200k_base"]) {
                    cardTokens[family] = send.cardText === "" ? 0 : await counter(family)(send.cardText);
                }
                measurements.push({
                    probe: probe.id,
                    maximum: send.maximum,
                    lanes: send.lanes,
                    items: send.items,
                    eventCandidates: send.eventCandidates,
                    runEvents: send.items.filter(({ lane, reason }) => lane === "flow" && reason === "timeline").length,
                    titles: send.items.filter(({ lane, reason }) => lane === "flow" && reason === "recent").length,
                    cardTokens,
                    selectMemoryMs: send.timings.selectMs,
                    tokenizeChatCalls: send.timings.tokenizeCalls,
                });
            }
            const med = (read) => median(measurements.map(read));
            variants.push({
                setting,
                settings,
                sends: measurements,
                median: {
                    maximum: med(({ maximum }) => maximum),
                    lanes: MEMORY_MANIFEST_LANES.map((lane) => ({
                        lane,
                        target: med(({ lanes }) => lanes.find((row) => row.lane === lane).target),
                        spent: med(({ lanes }) => lanes.find((row) => row.lane === lane).spent),
                    })),
                    runEvents: med(({ runEvents }) => runEvents),
                    titles: med(({ titles }) => titles),
                    cardTokens: {
                        claude: med(({ cardTokens }) => cardTokens.claude),
                        o200k_base: med(({ cardTokens }) => cardTokens.o200k_base),
                    },
                    selectMemoryMs: med(({ selectMemoryMs }) => selectMemoryMs),
                    tokenizeChatCalls: med(({ tokenizeChatCalls }) => tokenizeChatCalls),
                },
            });
        }
        const timeline = variants.find(({ setting }) => setting === "timeline");
        const before = variants.find(({ setting }) => setting === "before");
        const comparisons = timeline.sends.map((send, index) => {
            const run = new Set(
                send.items.filter(({ lane, reason }) => lane === "flow" && reason === "timeline").map(({ id }) => id),
            );
            const selected = new Set(send.items.map(({ id }) => id));
            const pagesLost = before.sends[index].items.filter(
                ({ lane, id }) => (lane === "pages" || lane === "required") && !selected.has(id),
            );
            return {
                probe: send.probe,
                eventCandidates: send.eventCandidates,
                heldByRun: send.eventCandidates.filter((id) => run.has(id)),
                pagesLost,
            };
        });
        const sum = (read) => comparisons.reduce((total, send) => total + read(send), 0);
        budgets.push({
            ...budget,
            variants,
            comparisons,
            totals: {
                eventCandidates: sum(({ eventCandidates }) => eventCandidates.length),
                heldByRun: sum(({ heldByRun }) => heldByRun.length),
                pagesLost: sum(({ pagesLost }) => pagesLost.length),
                onStageLost: sum(({ pagesLost }) => pagesLost.filter(({ reason }) => reason === "onStage").length),
            },
        });
    }

    print(`Recent timeline budgets (median over ${sends.length} probe sends per setting):`);
    print();
    printConditions({
        repeats: 1,
        rebuilds: 1,
        contexts: cases.map(({ maxContext }) => maxContext).join("/"),
        maxResponse: fixture.maxResponse,
        selectionTokenizer: "claude",
        flowCandidates: RETRIEVAL_LIMITS.flowCandidates,
    });
    print(
        `Timeline: auto split, shares ${Object.entries(STRUCTURED_MEMORY_LANE_SHARES)
            .map(([lane, share]) => `${lane} ${share}`)
            .join(" / ")}; lane cells are target/spent.`,
    );
    print();
    table(
        [
            "budget",
            "setting",
            "maximum",
            ...MEMORY_MANIFEST_LANES,
            "run events",
            "titles",
            "card claude",
            "card o200k_base",
            "selectMemory ms",
            "tokenizeChat calls",
        ],
        budgets.flatMap(({ budget, variants }) =>
            variants.map(({ setting, median: row }) => [
                budget,
                setting,
                row.maximum,
                ...row.lanes.map(
                    ({ target, spent }) =>
                        `${target === Number.MAX_SAFE_INTEGER ? "titles only" : fmt(target)}/${fmt(spent)}`,
                ),
                row.runEvents,
                row.titles,
                row.cardTokens.claude,
                row.cardTokens.o200k_base,
                row.selectMemoryMs,
                row.tokenizeChatCalls,
            ]),
        ),
    );
    print(`Events-lane overlap (D11) and pages lost, summed over ${sends.length} probe sends per budget:`);
    print();
    table(
        ["budget", "events-lane candidates (timeline)", "held by run (D11)", "pages lost", "of which onStage"],
        budgets.map(({ budget, totals }) => [
            budget,
            totals.eventCandidates,
            totals.heldByRun,
            totals.pagesLost,
            totals.onStageLost,
        ]),
    );
    print(
        '"before" uses manual targets flow 0 / pages 2000 / events 1500 / evidence 700 / threads 300, reproducing the old title-only card; pages lost are pages selected there (pages or required) but absent under timeline for the same query and budget.',
    );
    print();
}

async function runEstimate(fixture, story, estimate, entry) {
    print(`### estimate: the cost preview against the analysis calls`);
    print();
    printConditions();
    const turnText = new Map(story.turns.map((turn) => [turn.turn, `${turn.user}\n${turn.char}`]));
    const windowText = (call) => turnText.get(call.turn) ?? "";
    const windowBytes = [...turnText.values()].reduce((sum, text) => sum + Buffer.byteLength(text, "utf8"), 0);
    const families = {};
    for (const family of FAMILIES) {
        const ledger = await writerLedger(fixture.calls, counter(family));
        const overhead = await analysisOverhead(fixture.calls, windowText, counter(family));
        const windowTokens = overhead.find(({ part }) => part === "all").windowTokens;
        families[family] = { ledger, overhead, windowBytes, windowTokens, bytesPerToken: windowBytes / windowTokens };
    }
    entry.estimate = { preview: estimate, overheadConstant: MEMORY_CALL_OVERHEAD_TOKENS, families };
    table(
        [
            "family",
            "preview calls",
            "preview tokens",
            "analysis calls",
            "analysis input",
            "ratio actual/preview",
            "patch input (beside)",
            "compaction input (beside)",
            "window bytes/token",
        ],
        FAMILIES.map((family) => {
            const { ledger, bytesPerToken } = families[family];
            return [
                family,
                estimate.calls,
                estimate.estimatedTokens,
                ledger.analysis.calls,
                ledger.analysis.inputTokens,
                ledger.analysis.inputTokens / estimate.estimatedTokens,
                ledger.patch.inputTokens,
                ledger.compaction.inputTokens,
                bytesPerToken,
            ];
        }),
    );
    for (const family of FAMILIES) {
        print(
            `Analysis overhead over the window's raw text, ${family} (constant ${MEMORY_CALL_OVERHEAD_TOKENS} per call):`,
        );
        print();
        table(
            [
                "calls",
                "count",
                "input tokens",
                "window tokens",
                "overhead per call",
                "cast chars",
                "scene chars",
                "threads chars",
                "previous chars",
            ],
            families[family].overhead.map((row) => [
                row.part,
                row.calls,
                row.inputTokens,
                row.windowTokens,
                row.overheadPerCall,
                row.slots.cast,
                row.slots.scene,
                row.slots.threads,
                row.slots.previous,
            ]),
        );
    }
}

async function runSendTiming(fixture, story, entry) {
    print(`### send: the read path's components, warm cache`);
    print();
    printConditions();
    const queries = [
        story.probes.find(({ id }) => id === "needed-event"),
        story.probes.find(({ id }) => id === "control"),
    ];
    const rows = [];
    entry.send = { queries: [] };
    for (const probe of queries) {
        await fixture.send(probe.query);
        const reads = [];
        const selects = [];
        const addTexts = [];
        const gets = [];
        const tokenizeCalls = [];
        const tokenizeMs = [];
        const stalls = [];
        for (let repeat = 0; repeat < repeats; repeat++) {
            const {
                result: { result: send, addTextMs },
                stallMs,
            } = await longestStall(() => timeAddText(() => fixture.send(probe.query)));
            reads.push(send.timings.readMs);
            selects.push(send.timings.selectMs);
            addTexts.push(addTextMs);
            gets.push(send.cacheGets);
            tokenizeCalls.push(send.timings.tokenizeCalls);
            tokenizeMs.push(send.timings.tokenizeMs);
            stalls.push(stallMs);
        }
        const planning = Array.from({ length: repeats }, () => fixture.timePlanningRead());
        const measured = {
            probe: probe.id,
            readMemoryRecordsMs: median(reads),
            selectMemoryMs: median(selects),
            ofWhichAddTextMs: median(addTexts),
            cacheGets: median(gets),
            tokenizeCalls: median(tokenizeCalls),
            tokenizeMs: median(tokenizeMs),
            longestStallMs: median(stalls),
            planningMs: median(planning),
        };
        entry.send.queries.push(measured);
        rows.push([
            probe.id,
            measured.readMemoryRecordsMs,
            measured.selectMemoryMs,
            measured.ofWhichAddTextMs,
            measured.cacheGets,
            measured.tokenizeCalls,
            measured.tokenizeMs,
            measured.longestStallMs,
            measured.planningMs,
        ]);
    }
    table(
        [
            "query",
            "readMemoryRecords ms",
            "selectMemory ms",
            "of which addText ms",
            "cache keys requested",
            "tokenizeChat calls",
            "tokenizeChat busy ms",
            "longest stall ms",
            "readWriterSources ms (task)",
        ],
        rows,
    );
    print(
        `The last column times the writer task's planning read separately from a send. ` +
            `The send is \`readMemoryRecords\` and \`selectMemory\` alone: admission, assembly, and the hand-off are outside it. ` +
            `"tokenizeChat" is the selection's own counting (the dropped entries, the card's lines and parts, the trim), ` +
            `its busy time being the time any call was in flight, overlapping calls counted once; ` +
            `"longest stall" is the longest gap between two setImmediate ticks during the send: how long the thread was held. ` +
            `The scripted embedding answers without real I/O, so a production send yields once more, ` +
            `at the query's embedding call, than this one does.`,
    );
    print();
}

async function runCacheReads() {
    print(`## send: cache reads beside addText, fresh processor per pass with touches due`);
    print();
    printConditions();
    const rows = await timeCacheReads(dir, CACHE_SIZES, repeats);
    result.cacheReads = rows;
    table(
        ["texts", "distinct keys", "cache keys requested", "cache reads alone ms", "addText ms"],
        rows.map((row) => [row.texts, row.distinctKeys, row.cacheGets, row.cacheReadsMs, row.addTextMs]),
    );
}

function runFixtureCheckpoint(fixture, entry) {
    print(`### checkpoint: real saves over the fixture's records`);
    print();
    const file = path.join(fixture.dir, "resources.sqlite");
    const modes = sqliteModes(file);
    printConditions({ journal: modes.journal, synchronous: modes.synchronous });
    const first = fixture.checkpointSave("first");
    const second = fixture.checkpointSave("second");
    const replay = replayCheckpointPages(file, CHAT_ID, dir);
    entry.checkpoint = { firstMs: first, secondMs: second, replay };
    table(
        ["save", "ms"],
        [
            ["first", first],
            ["second, no change", second],
        ],
    );
    printReplay(replay);
}

function printReplay(replay) {
    print(`Replayed attribution (the same steps on a scratch page table; not the real save's split):`);
    print();
    table(
        [
            "round",
            "total ms",
            "read",
            "JSON.stringify",
            "byteLength",
            "row-id SHA",
            "join",
            "page SHA",
            "inserts",
            "residual",
            "raw bytes",
            "encoded bytes",
            "pages",
            "inserted",
        ],
        replay.map((round) => [
            round.round === 0 ? "first" : "second",
            round.totalMs,
            round.parts.read,
            round.parts.stringify,
            round.parts.byteLength,
            round.parts.idHash,
            round.parts.join,
            round.parts.pageHash,
            round.parts.insert,
            round.residualMs,
            round.rawBytes,
            round.encodedBytes,
            round.pages,
            round.inserted,
        ]),
    );
}

// The seeded runs are rows an older build left: recorded runs still holding their prompts. One live
// recording through the real writer and task service settles a run, which prunes the chat's run history
// in that commit; the saves are timed over what it leaves.
async function runSyntheticCheckpoint() {
    print(
        `## checkpoint: real saves over ${SYNTHETIC_RUNS.runs} seeded runs of ${SYNTHETIC_RUNS.inputBytes} bytes ` +
            `after one live recording`,
    );
    print();
    const story = generateStory({ language: "en", turns: MIN_STORY_TURNS, seed });
    const fixture = createFixture({ story, algorithm: "structuredMemory", dir });
    try {
        const file = path.join(fixture.dir, "resources.sqlite");
        const ref = { characterId: CHARACTER_ID, chatId: CHAT_ID };
        writeSyntheticRuns(fixture.store, ref, SYNTHETIC_RUNS.runs, SYNTHETIC_RUNS.inputBytes);
        const seeded = runPromptBytes(file, CHAT_ID);
        const modes = sqliteModes(file);
        printConditions({ journal: modes.journal, synchronous: modes.synchronous, storyTurns: story.turns.length });
        const recordStart = performance.now();
        // The first user message of turn 2 confirms turn 1: one window, one recorded commit.
        await fixture.record(story.turns[1].userId);
        const recordMs = performance.now() - recordStart;
        const left = runPromptBytes(file, CHAT_ID);
        const first = fixture.checkpointSave("first");
        const second = fixture.checkpointSave("second");
        const replay = replayCheckpointPages(file, CHAT_ID, dir);
        result.checkpointSynthetic = {
            ...SYNTHETIC_RUNS,
            seeded,
            recordMs,
            left,
            firstMs: first,
            secondMs: second,
            replay,
        };
        table(
            ["memory_runs", "rows", "holding prompts", "prompt bytes", "run data bytes"],
            [
                ["seeded", seeded.runs, seeded.holding, seeded.promptBytes, seeded.dataBytes],
                ["after the recording", left.runs, left.holding, left.promptBytes, left.dataBytes],
            ],
        );
        table(
            ["step", "ms"],
            [
                ["the recording (one window, its calls scripted)", recordMs],
                ["first save", first],
                ["second save, no change", second],
            ],
        );
        printReplay(replay);
    } finally {
        await fixture.dispose();
    }
}

async function runHealth() {
    print(`## health: readHealth over many events and runs`);
    print();
    printConditions({ budgetBytes: MEMORY_HEALTH_ROUND_BYTES });
    const rows = [];
    for (const shape of HEALTH_SHAPES) {
        const setupStart = performance.now();
        const scratch = createHealthStore(dir, shape);
        const setupMs = performance.now() - setupStart;
        try {
            const { medianMs, answered } = timeHealth(scratch, MEMORY_HEALTH_ROUND_BYTES, repeats);
            rows.push({ ...shape, medianMs, answered, setupMs });
        } finally {
            scratch.dispose();
        }
    }
    result.health = rows;
    table(
        ["chats", "events per chat", "runs per chat", "event body bytes", "median ms", "refs answered", "setup s"],
        rows.map((row) => [
            row.chats,
            row.events,
            row.runs,
            row.bodyBytes,
            row.medianMs,
            row.answered,
            row.setupMs / 1000,
        ]),
    );
    for (const row of rows.filter((row) => row.setupMs > HEALTH_SETUP_NOTICE_MS)) {
        print(
            `Writing the ${row.chats} chats of ${row.events} events and ${row.runs} runs took ${seconds(row.setupMs)}, ` +
                `longer than a minute; that is the store's bulk write, not the health read.`,
        );
        print();
    }
}

async function runRate() {
    print(`## rate: the revisions route under the default limiter, real server, real time`);
    print();
    printConditions({ secondsPerCase: RATE_SECONDS });
    const rows = [];
    for (const testCase of RATE_CASES) {
        const caseStart = performance.now();
        const measured = await runRateCase({ ...testCase, seconds: RATE_SECONDS });
        rows.push({ ...measured, wallMs: performance.now() - caseStart });
        print(`Ran "${testCase.name}" in ${seconds(performance.now() - caseStart)}.`);
    }
    print();
    result.rate = rows;
    table(
        [
            "case",
            "chats",
            "delay ms",
            "read before",
            "revision calls",
            "load calls",
            "first-minute requests",
            "denied",
            "first 429 at s",
            "latency median ms",
            "latency p95 ms",
            "limit",
        ],
        rows.map((row) => [
            row.name,
            row.chats,
            row.callDelayMs,
            row.loadBefore ? "yes" : "no",
            row.revisionRequests,
            row.loadRequests,
            row.firstMinuteRequests,
            row.denied,
            row.firstDeniedAtS === null ? "none" : row.firstDeniedAtS,
            row.revisionLatencyMs.median,
            row.revisionLatencyMs.p95,
            row.limit,
        ]),
    );
    const neighbour = rows.find((row) => row.neighbour);
    if (neighbour) {
        print(`The neighbour route (GET /api/resources/ui/main every 10 ms) beside 60 chats, per ten seconds:`);
        print();
        table(
            ["from s", "requests", "denied"],
            neighbour.neighbour.map((bucket) => [bucket.bucketS, bucket.requests, bucket.denied]),
        );
    }
    print(
        `The walker is a serial loop reproducing the client's two-second recheck window for one chat per call; ` +
            `the client code itself did not run, and the seeding requests count against the same per-IP window.`,
    );
    print();
}

async function runCache() {
    result.cache = {};
    for (const language of languages) {
        for (const turns of turnCounts) {
            const key = `${language}-${turns}`;
            const startTurn = replayStartTurn ?? 1;
            const endTurn = replayTurnsCount !== undefined ? Math.min(turns, startTurn + replayTurnsCount - 1) : turns;
            const replay = await runCacheReplay({
                language,
                turns,
                seed,
                replayStartTurn: startTurn,
                replayEndTurn: endTurn,
                ...(hasExplicitMaxContext ? { maxContext } : {}),
                ...(memoryMaxTokens !== undefined ? { memoryMaxTokens } : {}),
                dir,
                tokenizers,
            });
            result.cache[key] = replay;

            const c = replay.conditions;
            const s = replay.summary;
            print(`## cache: multi-turn prompt cache replay (${key})`);
            print();
            printConditions({
                repeats: 1,
                language: c.language,
                turns: c.turns,
                replayRange: `${c.replayStartTurn}-${c.replayEndTurn}`,
                maxContext: c.maxContext,
                memoryMaxTokens: c.memoryMaxTokens ?? "ratio",
                windowTurns: c.windowTurns,
                volatileBeforeLastUser: c.volatileBeforeLastUser,
                automaticCachePoint: c.automaticCachePoint,
                turnIntervalMs: c.turnIntervalMs,
                models: `${c.models.anthropic}/${c.models.openai}`,
            });

            print(
                `Provider prefix and estimated cost summary (${s.turnsReplayed} replayed, ${s.comparableTurns} comparable turns, ${s.prefixRebuilds} prefix rebuilds, ${s.compactionCount} compactions, ${s.rawBufferTrims} raw buffer trims, ${s.coalescedTurns} coalesced turns, ${s.estimatedTtlExpiries} estimated TTL expiries):`,
            );
            print();
            const providerRows = ["anthropic", "openai"].map((provider) => {
                const p = s.providers[provider];
                return [
                    provider,
                    p.modelId,
                    `${p.cacheHits}/${p.comparableTurns} (${(p.cacheHitRate * 100).toFixed(1)}%)`,
                    `${fmt(p.avgMatchedPrefixTokens)} / ${fmt(p.medianMatchedPrefixTokens)}`,
                    `${fmt(p.avgEffectiveCacheReadTokens)} / ${fmt(p.medianEffectiveCacheReadTokens)}`,
                    fmt(p.avgScatteredMatchTokens),
                    p.cost ? formatUsd(p.cost.uncachedInputUsd) : "—",
                    p.cost ? formatUsd(p.cost.cacheReadUsd) : "—",
                    p.cost ? formatUsd(p.cost.cacheWriteUsd) : "—",
                    p.cost ? formatUsd(p.cost.totalUsd) : "—",
                    p.cost ? formatUsd(p.cost.perTurnTotalUsd) : "—",
                ];
            });
            table(
                [
                    "provider",
                    "model",
                    "hits (rate)",
                    "matched prefix avg/med",
                    "cache read avg/med",
                    "scattered avg",
                    "uncached USD",
                    "read USD",
                    "write USD",
                    "total USD",
                    "USD/turn",
                ],
                providerRows,
            );

            print(`First-break causes across ${s.comparableTurns} comparable turns:`);
            print();
            const breakCategories = [
                "static",
                "memory_prefix",
                "raw_history",
                "memory_volatile",
                "latest_user",
                "other",
                "none",
            ];
            table(
                ["provider", ...breakCategories],
                ["anthropic", "openai"].map((provider) => {
                    const counts = s.providers[provider].firstBreakCategories;
                    return [provider, ...breakCategories.map((cat) => counts[cat])];
                }),
            );

            print(`Memory item change totals across ${s.comparableTurns} comparable turns:`);
            print();
            const itemCategories = [
                "unchanged",
                "order_only",
                "relative_time_only",
                "content_changed",
                "added",
                "excluded",
            ];
            table(
                ["category", "items", "tokens"],
                itemCategories.map((cat) => [cat, s.itemChangeCounts[cat], s.itemChangeTokens[cat]]),
            );

            table(
                ["section tokens", "min", "median", "max"],
                [
                    ["memory card", s.memoryCardTokens.min, s.memoryCardTokens.median, s.memoryCardTokens.max],
                    ["raw history", s.rawHistoryTokens.min, s.rawHistoryTokens.median, s.rawHistoryTokens.max],
                ],
            );

            const sampleTurns = selectSampleTurns(replay.turns);
            print(`Turn-by-turn progression (${sampleTurns.length} of ${replay.turns.length} turns shown):`);
            print();
            table(
                [
                    "turn",
                    "items",
                    "card tok",
                    "raw tok",
                    "anth in/pfx/rd/wr",
                    "anth break",
                    "oai in/pfx/rd",
                    "oai break",
                    "item churn (unch/ord/rt/chg/add/exc)",
                ],
                sampleTurns.map((row) => {
                    const a = row.providers.anthropic.vsPrevious.tokenMetrics;
                    const o = row.providers.openai.vsPrevious.tokenMetrics;
                    const d = row.itemsDiff?.counts;
                    return [
                        row.turn,
                        row.memoryItemCount,
                        row.memoryCardTokens,
                        row.rawHistoryTokens,
                        `${a.totalInputTokens}/${a.matchedPrefixTokens}/${a.cacheReadTokens}/${a.cacheWriteTokens}`,
                        a.firstBreakCategory,
                        `${o.totalInputTokens}/${o.matchedPrefixTokens}/${o.cacheReadTokens}`,
                        o.firstBreakCategory,
                        d
                            ? `${d.unchanged}/${d.order_only}/${d.relative_time_only}/${d.content_changed}/${d.added}/${d.excluded}`
                            : "—",
                    ];
                }),
            );
        }
    }
}

/** A count per name as `name n, name n`, zero counts left out; a dash when all are zero. */
function nonZero(counts) {
    const parts = Object.entries(counts)
        .filter(([, count]) => count > 0)
        .map(([name, count]) => `${name} ${count}`);
    return parts.length > 0 ? parts.join(", ") : "—";
}

/** A cost with a fixed number of decimals: the lanes of a replay differ past the third. */
function usdFine(usd, digits) {
    return usd === undefined || usd === null ? "—" : `$${usd.toFixed(digits)}`;
}

async function runLore() {
    result.lore = {};
    for (const language of languages) {
        for (const turns of turnCounts) {
            const key = `${language}-${turns}`;
            result.lore[key] = {};
            // Counted with the family the replays count the prompt with (their default).
            const characterDescription = await generateStoryDescription(
                generateStory({ language, turns, seed }),
                loreDescriptionTokens,
                counter("claude"),
            );
            // The heavy budget is the lower quartile of what the turns would use with nothing left out, so
            // the budget pass leaves an entry out on about three turns of four.
            let heavy = null;
            if (loreScenarios.some((name) => LORE_SCENARIOS[name].heavy)) {
                const demand = await measureLoreDemand({ language, turns, seed, tokenizers });
                const sorted = [...demand].sort((a, b) => a - b);
                const budget = sorted[Math.floor(sorted.length / 4)];
                heavy = {
                    budget,
                    shortTurns: demand.filter((tokens) => tokens > budget).length,
                    demand: { min: sorted[0], median: median(sorted), max: sorted[sorted.length - 1] },
                };
            }
            for (const name of loreScenarios) {
                const scenario = LORE_SCENARIOS[name];
                const edits = scenario.edits
                    ? [Math.round(turns / 3), Math.round((turns * 2) / 3)].map((turn, index) => ({
                          turn,
                          entry: 0,
                          patch: { comment: `World, revision ${index + 2}` },
                      }))
                    : [];
                const startedAt = performance.now();
                const replay = await runLoreReplay({
                    language,
                    turns,
                    seed,
                    ...(hasExplicitMaxContext ? { maxContext } : {}),
                    ...(memoryMaxTokens !== undefined ? { memoryMaxTokens } : {}),
                    dir,
                    tokenizers,
                    lanes: LORE_LANES,
                    structuredMemory: scenario.memory,
                    turnIntervalMs: LORE_TURN_INTERVAL_MS,
                    ...(scenario.session ? { session: LORE_SESSION } : {}),
                    ...(scenario.heavy ? { loreBudgetTokens: heavy.budget } : {}),
                    ...(scenario.scanDepth !== undefined ? { loreScanDepth: scenario.scanDepth } : {}),
                    loreEdits: edits,
                    characterDescription,
                });
                const elapsedMs = performance.now() - startedAt;
                result.lore[key][name] = { ...replay, elapsedMs, ...(scenario.heavy ? { heavy } : {}) };

                const c = replay.conditions;
                print(`## lore: lorebook prompt cache replay (${key}, ${name})`);
                print();
                printConditions({
                    repeats: 1,
                    language: c.language,
                    turns: c.turns,
                    maxContext: c.maxContext,
                    structuredMemory: c.structuredMemory ? "on" : "off",
                    automaticCachePoint: c.automaticCachePoint,
                    schedule: c.session
                        ? `${c.session.turns} turns ${c.turnIntervalMs / 1000} s apart then a pause of ${c.session.pauseMs / 1000} s`
                        : `every turn ${c.turnIntervalMs / 1000} s apart`,
                    providerCacheLifetimeMs: c.providerCacheLifetimeMs,
                    assumedCacheLifetimeMs: c.assumedCacheLifetimeMs,
                    anthropicLookbackBlocks: c.anthropicLookbackBlocks,
                    loreBudgetTokens: c.loreBudgetTokens,
                    loreScanDepth: c.loreScanDepth,
                    lorebook: `${c.lorebook.entries} entries (${c.lorebook.alwaysActive} always active)`,
                    characterDescriptionTokens: c.characterDescriptionTokens,
                    models: `${c.models.anthropic}/${c.models.openai}`,
                    replayTime: seconds(elapsedMs),
                });
                if (scenario.heavy) {
                    print(
                        `Lore budget ${heavy.budget}: the lower quartile of what a turn would use with nothing left out ` +
                            `(min ${heavy.demand.min}, median ${fmt(heavy.demand.median)}, max ${heavy.demand.max}), ` +
                            `short on ${heavy.shortTurns} of ${turns} turns.`,
                    );
                    print();
                }
                if (c.loreEdits.length > 0) {
                    print(
                        `Lorebook edits: ${c.loreEdits
                            .map((edit) => `entry ${edit.entry} (${edit.fields.join(", ")}) before turn ${edit.turn}`)
                            .join("; ")}.`,
                    );
                    print();
                }
                const churn = replay.churn;
                print(
                    `Lore churn: ${fmt(churn.avgActive)} keyword entries active per turn (median ${fmt(churn.medianActive)}, ` +
                        `max ${churn.maxActive}), ${fmt(churn.avgTurnedOn)} turning on and ${fmt(churn.avgTurnedOff)} turning off ` +
                        `per turn, a change on ${churn.turnsWithChange} of ${Math.max(0, turns - 1)} turns, median run of ` +
                        `${fmt(churn.medianRunLength)} turns active. Lanes saw the same active entries: ` +
                        `${churn.lanesAgree ? "yes" : "NO"}; the same Structured Memory records: ` +
                        `${replay.memoryRecordsIdentical ? "yes" : "NO"}.`,
                );
                print();
                const first = replay.lanes[0].summary;
                print(
                    `Sends whose prompt lacks part of the stored history: ${first.partialHistoryTurns} of ${first.turnsReplayed}; ` +
                        `sends on which the budget left an entry out: ${first.budgetRejectionTurns}; ` +
                        `Structured Memory prefix rebuilds: ${first.prefixRebuilds}. ` +
                        `First break: \`static\` is the system text before the history, which holds the lorebook card; ` +
                        `\`raw_history\` is the ordinary turn with a lore tail or volatile memory, whose place the ` +
                        `previous send's user message takes; \`none\` is a pure append. "static changes" counts the ` +
                        `sends whose text before memory and history differs from the send before.`,
                );
                print();
                for (const provider of ["anthropic", "openai"]) {
                    print(`${provider} (${c.models[provider]}), one row per lane:`);
                    print();
                    table(
                        [
                            "lane",
                            "hits (rate)",
                            "cold turns",
                            "read avg/med",
                            "total USD",
                            "USD/turn",
                            "first break",
                            "static changes",
                            "lore rebuilds",
                            "overBudget applies",
                            "card/retained/tail med",
                            "read avg on rebuild / reuse",
                        ],
                        replay.lanes.map(({ lane, summary }) => {
                            const p = summary.providers[provider];
                            // "forced": rebuilt only because the lane asked. A lane can also ask on a send
                            // that another reason rebuilds anyway, which costs nothing more.
                            const askedInVain = summary.forcedRebuildsAsked - summary.forcedRebuilds;
                            const forced = [
                                ...(summary.forcedRebuilds > 0 ? [`${summary.forcedRebuilds} forced`] : []),
                                ...(askedInVain > 0 ? [`${askedInVain} asked on a send that rebuilt anyway`] : []),
                            ];
                            const rebuilds = summary.rebuilds
                                ? nonZero(summary.rebuilds) + (forced.length > 0 ? ` (${forced.join(", ")})` : "")
                                : "—";
                            return [
                                lane.name,
                                `${p.cacheHits}/${p.comparableTurns} (${(p.cacheHitRate * 100).toFixed(1)}%)`,
                                p.coldTurns,
                                `${fmt(p.avgEffectiveCacheReadTokens)} / ${fmt(p.medianEffectiveCacheReadTokens)}`,
                                usdFine(p.cost?.totalUsd, 4),
                                usdFine(p.cost?.perTurnTotalUsd, 5),
                                nonZero(p.firstBreakCategories),
                                summary.leadingStaticChanges,
                                rebuilds,
                                summary.overBudgetTurns ?? "—",
                                summary.cardTokens
                                    ? `${fmt(summary.cardTokens.median)} / ${fmt(summary.retainedTokens.median)} / ${fmt(summary.tailTokens.median)}`
                                    : "—",
                                p.readOnRebuild
                                    ? `${fmt(p.readOnRebuild.avgReadTokens)} (${p.readOnRebuild.turns}) / ${fmt(p.readOnReuse.avgReadTokens)} (${p.readOnReuse.turns})`
                                    : "—",
                            ];
                        }),
                    );
                }
            }
        }
    }
}

function selectSampleTurns(turns) {
    if (turns.length <= 16) return turns;
    const picked = new Set([0, 1, 2, 3, 4, 5, 6, 7, turns.length - 3, turns.length - 2, turns.length - 1]);
    const step = Math.max(1, Math.floor((turns.length - 1) / 12));
    for (let i = 0; i < turns.length; i += step) {
        picked.add(i);
    }
    return [...picked]
        .filter((idx) => idx >= 0 && idx < turns.length)
        .sort((a, b) => a - b)
        .map((idx) => turns[idx]);
}
