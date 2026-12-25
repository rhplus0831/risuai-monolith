#!/usr/bin/env node
// Probes where one send's time goes on a real server's data, without touching that data and without
// printing any of its content. Run it from the server's own checkout (the same version the server
// runs), on the machine that holds the save directory:
//
//   node util/sendProbe.mjs --save <save dir> --character <id> --chat <id>
//                           [--kind preview|send] [--runs 5] [--network embeddings|none]
//                           [--input text] [--tokenizer-caching on|off] [--work dir] [--out dir]
//                           [--no-profile] [--keep] [--verbose] [--timeout seconds]
//
// What it does:
// 1. Copies `data/resources.sqlite` and `data/vectors.sqlite` with SQLite's online backup (safe while
//    the server runs and writes its WAL) into a temporary save, symlinks `assets/`, and seeds a private
//    `models/transformers/` cache from the source cache. Nothing else of the save is read: no password,
//    keys, request history, or backups.
// 2. Reads the copy directly for the chat's size, its Structured Memory record counts, a few settings
//    flags, and the stage timings (`generationInfo.stageTiming`) the server stored with recent replies.
// 3. Starts the server in this process on the copy (`createServerContext`, authentication bypassed, no
//    listener, no background tasks) and runs the chat's job `--runs` times through `POST
//    /api/generations`, as the tab would. `preview` (the default) runs the whole prompt assembly,
//    Structured Memory included, and ends before the reply request. `send` appends `--input` to the
//    copy's chat and is aborted at its first model request, so the time to that request is measured.
// 4. Times what can be timed from outside: the job's wall time and stages, token counting
//    (`ChatTokenCounter`, which waits on the tokenizer worker), the embedding methods of
//    `HypaProcesser` (cache reads, local or remote embedding), outbound `fetch` in this process, the script
//    worker pool (regex, Lua), and the event loop's longest stall. Then one more run under the V8
//    CPU profiler reconstructs the main thread's timeline: self time by function and file, and the span
//    and inclusive time of the named steps (`assemblePrompt`, `structuredMemoryStep`, `selectMemory`...).
//
// Model requests never leave this process: any `fetch` that carries the provider dispatcher
// (`server/src/llm/providerFetch.ts`) or targets a completion endpoint is refused and counted. With
// `--network embeddings` (the default) embedding and remote token-count requests go out as they do on
// the server, with the server's credentials. `--network none` restricts probe fetches and local model
// worker downloads to loopback. A missing model or remote embedding can cause similarity to fail,
// and the send continues without it, as on the server.
//
// `--tokenizer-caching on|off` sets the copy's `useTokenizerCaching` (Settings, Tokenizer Caching) before the
// server opens it. Since the persistent token count cache (`save/data/tokenCounts.sqlite`, not copied, so the
// first run counts cold) holds local counts whatever the setting says, it only switches the in-memory id cache:
// with either value the warm runs read stored counts, and "off" no longer measures uncached counting.
//
// The report (`report.md`, `report.json`, `cpu.cpuprofile` in `--out`) holds timings, counts, byte
// sizes, host names, function names and source paths: no message, lore, memory or setting text. Server
// console output is suppressed while the probe runs (it can carry content); `--verbose` shows it, and
// also the text of a job's error. The temporary copy is deleted at the end unless `--keep`.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
    cpSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    rmSync,
    statSync,
    symlinkSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { Session } from "node:inspector/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { backup, DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const USAGE = `Usage: node util/sendProbe.mjs --save <save dir> --character <id> --chat <id>
       [--kind preview|send] [--runs 5] [--network embeddings|none] [--input text]
       [--tokenizer-caching on|off] [--work dir] [--out dir] [--no-profile] [--keep] [--verbose] [--timeout seconds]`;

const { values: args } = parseArgs({
    options: {
        save: { type: "string" },
        character: { type: "string" },
        chat: { type: "string" },
        kind: { type: "string", default: "preview" },
        runs: { type: "string", default: "5" },
        network: { type: "string", default: "embeddings" },
        input: { type: "string", default: "." },
        work: { type: "string" },
        out: { type: "string" },
        "tokenizer-caching": { type: "string" },
        "no-profile": { type: "boolean", default: false },
        keep: { type: "boolean", default: false },
        verbose: { type: "boolean", default: false },
        timeout: { type: "string", default: "300" },
        help: { type: "boolean", default: false },
    },
});
if (args.help || !args.save || !args.character || !args.chat) {
    console.log(USAGE);
    process.exit(args.help ? 0 : 2);
}
if (!["preview", "send"].includes(args.kind)) throw new Error(`--kind must be preview or send, not ${args.kind}`);
if (!["embeddings", "none"].includes(args.network)) {
    throw new Error(`--network must be embeddings or none, not ${args.network}`);
}
if (args["tokenizer-caching"] !== undefined && !["on", "off"].includes(args["tokenizer-caching"])) {
    throw new Error(`--tokenizer-caching must be on or off, not ${args["tokenizer-caching"]}`);
}
const RUNS = Number(args.runs);
const TIMEOUT_MS = Number(args.timeout) * 1000;
if (!Number.isInteger(RUNS) || RUNS < 1) throw new Error("--runs must be a positive integer");
if (!(TIMEOUT_MS > 0)) throw new Error("--timeout must be a positive number of seconds");
if (Number(process.versions.node.split(".")[0]) < 24) throw new Error("Node 24 or later is required");

const SOURCE = path.resolve(args.save);
const CHARACTER_ID = args.character;
const CHAT_ID = args.chat;
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const OUT = path.resolve(args.out ?? `send-probe-${stamp}`);
for (const file of ["data/resources.sqlite"]) {
    if (!existsSync(path.join(SOURCE, file))) throw new Error(`No ${file} under ${SOURCE}`);
}

// --- output ------------------------------------------------------------------------------------

const realConsole = { log: console.log, warn: console.warn, error: console.error, info: console.info };
const lines = [];
const print = (line = "") => {
    lines.push(line);
    realConsole.log(line);
};
const table = (headers, rows) => {
    print(`| ${headers.join(" | ")} |`);
    print(`| ${headers.map(() => "---").join(" | ")} |`);
    for (const row of rows)
        print(`| ${row.map((cell) => (cell === undefined || cell === null ? "" : cell)).join(" | ")} |`);
    print();
};
const ms = (value) => (value === null || value === undefined || Number.isNaN(value) ? "" : value.toFixed(1));
const median = (values) => {
    const sorted = values.filter((value) => typeof value === "number" && !Number.isNaN(value)).sort((a, b) => a - b);
    if (sorted.length === 0) return null;
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
let suppressed = 0;
const silenceServer = () => {
    if (args.verbose) return;
    for (const name of Object.keys(realConsole)) {
        console[name] = () => {
            suppressed++;
        };
    }
};
const restoreConsole = () => Object.assign(console, realConsole);

// --- timers that count overlapping calls once -------------------------------------------------

function meter() {
    const state = { calls: 0, ms: 0, busyMs: 0, items: 0, active: 0, since: 0 };
    return {
        state,
        begin(items = 0) {
            state.calls++;
            state.items += items;
            if (state.active++ === 0) state.since = performance.now();
            return performance.now();
        },
        end(started) {
            const now = performance.now();
            state.ms += now - started;
            if (--state.active === 0) state.busyMs += now - state.since;
        },
        snapshot: () => ({ calls: state.calls, ms: state.ms, busyMs: state.busyMs, items: state.items }),
    };
}
const diff = (after, before) => Object.fromEntries(Object.keys(after).map((key) => [key, after[key] - before[key]]));

/** Wraps `owner[name]` (sync or async) with `m`; `items` reads a count from the arguments. */
function wrap(owner, name, m, items = () => 0, after) {
    const original = owner[name];
    if (typeof original !== "function") return false;
    owner[name] = function (...callArgs) {
        const started = m.begin(items(callArgs));
        let result;
        try {
            result = original.apply(this, callArgs);
        } catch (error) {
            m.end(started);
            throw error;
        }
        if (result && typeof result.then === "function") {
            return result.then(
                (value) => {
                    m.end(started);
                    after?.(value, callArgs);
                    return value;
                },
                (error) => {
                    m.end(started);
                    throw error;
                },
            );
        }
        m.end(started);
        after?.(result, callArgs);
        return result;
    };
    return true;
}

// --- 1. the copy -------------------------------------------------------------------------------

const workParent = path.resolve(args.work ?? os.tmpdir());
mkdirSync(workParent, { recursive: true });
const WORK = mkdtempSync(path.join(workParent, "risu-send-probe-"));
const rootDir = path.join(WORK, "root");
const savePath = path.join(rootDir, "save");
let context = null;

async function snapshotDatabase(from, to) {
    const db = new DatabaseSync(from, { readOnly: true });
    try {
        await backup(db, to);
    } finally {
        db.close();
    }
}

/** A directory link: a junction on Windows, which needs no symlink privilege. */
const links = [];
function linkDir(target, link) {
    symlinkSync(path.resolve(target), link, process.platform === "win32" ? "junction" : "dir");
    links.push(link);
}

/** Removes the links themselves, so the copy's removal can never reach the save they point into. */
function unlinkAll() {
    for (const link of links) {
        try {
            if (lstatSync(link).isSymbolicLink()) unlinkSync(link);
        } catch (error) {
            if (error?.code !== "ENOENT") return false;
        }
    }
    return links.every((link) => !existsSync(link));
}

async function prepareCopy() {
    // The server root, as `util/playwright/measureTransformLua.mjs` builds one: a stub client build,
    // the public Lua files and tokenizer assets of this checkout, and its version.
    mkdirSync(path.join(rootDir, "dist"), { recursive: true });
    writeFileSync(path.join(rootDir, "dist", "index.html"), "<!doctype html><html><head></head><body></body></html>");
    linkDir(path.join(ROOT, "public"), path.join(rootDir, "public"));
    mkdirSync(path.join(rootDir, "server"));
    linkDir(path.join(ROOT, "server/assets"), path.join(rootDir, "server/assets"));
    cpSync(path.join(ROOT, "version.json"), path.join(rootDir, "version.json"));
    mkdirSync(path.join(savePath, "data"), { recursive: true });
    const started = performance.now();
    const copied = {};
    for (const file of ["data/resources.sqlite", "data/vectors.sqlite"]) {
        const from = path.join(SOURCE, file);
        if (!existsSync(from)) continue;
        await snapshotDatabase(from, path.join(savePath, file));
        copied[file] = statSync(path.join(savePath, file)).size;
    }
    const assets = path.join(SOURCE, "assets");
    if (existsSync(assets) && statSync(assets).isDirectory()) linkDir(assets, path.join(savePath, "assets"));
    const modelCache = path.join(savePath, "models", "transformers");
    const sourceCache = path.join(SOURCE, "models", "transformers");
    mkdirSync(modelCache, { recursive: true });
    if (existsSync(sourceCache) && statSync(sourceCache).isDirectory()) {
        // Copy the targets of cache symlinks so worker writes stay inside the probe save.
        cpSync(sourceCache, modelCache, { recursive: true, dereference: true });
    }
    return { ms: performance.now() - started, copied };
}

// --- 2. what the copy holds --------------------------------------------------------------------

function inspectCopy() {
    const db = new DatabaseSync(path.join(savePath, "data/resources.sqlite"), { readOnly: true });
    try {
        const tables = new Set(
            db
                .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
                .all()
                .map((row) => row.name),
        );
        // Inspection precedes server startup and its schema migration.
        const mark = db
            .prepare("PRAGMA table_info(chats)")
            .all()
            .some(({ name }) => name === "trashedAt")
            ? "trashedAt"
            : "NULL AS trashedAt";
        const join = tables.has("chatMetadata") ? " JOIN chatMetadata ON chatSeq = seq" : "";
        const chat = db
            .prepare(`SELECT seq, meta, ${mark} FROM chats${join} WHERE characterId = ? AND id = ?`)
            .get(CHARACTER_ID, CHAT_ID);
        if (!chat) throw new Error("The chat was not found in the copy: check --character and --chat");
        const meta = JSON.parse(chat.meta);
        const binding = {
            presetId: typeof meta.promptPresetId === "string" && meta.promptPresetId ? meta.promptPresetId : null,
            modelPresetId: typeof meta.modelPresetId === "string" && meta.modelPresetId ? meta.modelPresetId : null,
            personaId: typeof meta.bindedPersona === "string" && meta.bindedPersona ? meta.bindedPersona : null,
            review: meta.bindingReview === true,
        };
        const messages = db
            .prepare(
                "SELECT count(*) AS count, coalesce(sum(length(CAST(data AS BLOB))), 0) AS bytes FROM messages WHERE chatSeq = ?",
            )
            .get(chat.seq);
        const memory = {};
        for (const name of ["memory_pages", "memory_events", "memory_threads", "memory_runs", "memory_chapters"]) {
            if (!tables.has(name)) continue;
            memory[name.replace("memory_", "")] = db
                .prepare(
                    `SELECT count(*) AS count, coalesce(sum(length(CAST(data AS BLOB))), 0) AS bytes FROM ${name} WHERE chatSeq = ?`,
                )
                .get(chat.seq);
        }
        // The stage timings the server stored with the newest replies (numbers only).
        const stored = [];
        for (const row of db
            .prepare("SELECT data FROM messages WHERE chatSeq = ? ORDER BY position DESC LIMIT 400")
            .iterate(chat.seq)) {
            if (stored.length >= 20) break;
            let message;
            try {
                message = JSON.parse(row.data);
            } catch {
                continue;
            }
            const timing = message?.role === "char" ? message.generationInfo?.stageTiming : undefined;
            if (!timing) continue;
            const pick = (key) => (typeof timing[key] === "number" ? timing[key] : null);
            stored.push({
                stage1: pick("stage1"),
                stage2: pick("stage2"),
                stage3: pick("stage3"),
                stage4: pick("stage4"),
                inputTokens:
                    typeof message.generationInfo.inputTokens === "number" ? message.generationInfo.inputTokens : null,
                at: typeof message.time === "number" ? new Date(message.time).toISOString() : null,
            });
        }
        // Settings flags that change the cost: booleans, numbers, and the embedding model's name only.
        const settings = {};
        const section = (kind) => {
            const row = db.prepare("SELECT data FROM resources WHERE kind = ? AND id = 'main'").get(kind);
            try {
                return row ? JSON.parse(row.data) : null;
            } catch {
                return null;
            }
        };
        const providers = section("providers");
        for (const key of ["useTokenizerCaching", "googleClaudeTokenizing", "requestHistoryContent"]) {
            if (providers && (typeof providers[key] === "boolean" || typeof providers[key] === "number")) {
                settings[key] = providers[key];
            }
        }
        const media = section("memoryTranslateMedia");
        if (media && typeof media.hypaModel === "string") settings.hypaModel = media.hypaModel;
        return { binding, trashed: chat.trashedAt !== null, messages, memory, stored, settings };
    } finally {
        db.close();
    }
}

function inspectVectors() {
    const file = path.join(savePath, "data/vectors.sqlite");
    if (!existsSync(file)) return null;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        const out = {};
        for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
            out[name] = db.prepare(`SELECT count(*) AS count FROM "${name.replaceAll('"', '""')}"`).get().count;
        }
        return out;
    } finally {
        db.close();
    }
}

// --- 3. instrumentation, installed before the server's modules load ----------------------------

const meters = {
    tokenizeChat: meter(),
    loadCachedDocuments: meter(),
    addText: meter(),
    getCachedQueries: meter(),
    getEmbeds: meter(),
    fetch: meter(),
    runScripts: meter(),
    regex: meter(),
    runLua: meter(),
};
const extra = { cacheMisses: 0 };
const fetches = [];
let onProviderRequest = null;

const COMPLETION_PATH = /\/(chat\/completions|completions|messages|responses)$|:(stream)?generateContent$/;
const realFetch = globalThis.fetch;
globalThis.fetch = async function probeFetch(input, init) {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const provider = Boolean(init && "dispatcher" in init) || COMPLETION_PATH.test(url.pathname);
    const loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname);
    const record = { host: url.host, provider, blocked: false, ms: 0, status: null, at: performance.now() };
    fetches.push(record);
    if (provider || (args.network === "none" && !loopback)) {
        record.blocked = true;
        if (provider) onProviderRequest?.(record);
        throw new TypeError("sendProbe: outbound request refused");
    }
    const started = meters.fetch.begin();
    try {
        const response = await realFetch(input, init);
        record.status = response.status;
        return response;
    } finally {
        meters.fetch.end(started);
        record.ms = performance.now() - started;
    }
};

async function installPrototypeMeters() {
    const { ChatTokenCounter } = await import(pathToFileURL(path.join(ROOT, "shared/prompt/chatTokens.ts")).href);
    const { HypaProcesser } = await import(pathToFileURL(path.join(ROOT, "server/src/prompt/embeddings.ts")).href);
    const count = (callArgs) => (Array.isArray(callArgs[0]) ? callArgs[0].length : 1);
    const installed = {
        tokenizeChat: wrap(ChatTokenCounter.prototype, "tokenizeChat", meters.tokenizeChat),
        loadCachedDocuments: wrap(
            HypaProcesser.prototype,
            "loadCachedDocuments",
            meters.loadCachedDocuments,
            count,
            (missing) => {
                if (Array.isArray(missing)) extra.cacheMisses += missing.length;
            },
        ),
        addText: wrap(HypaProcesser.prototype, "addText", meters.addText, count),
        getCachedQueries: wrap(HypaProcesser.prototype, "getCachedQueries", meters.getCachedQueries, count),
        getEmbeds: wrap(HypaProcesser.prototype, "getEmbeds", meters.getEmbeds, count),
    };
    return installed;
}

// --- 4. the CPU profile's timeline ---------------------------------------------------------------

const NAMED_STEPS = [
    "runSend",
    "loadJobScope",
    "assemblePrompt",
    "runCurrentChatFunction",
    "activateLore",
    "structuredMemoryStep",
    "readMemoryRecords",
    "selectMemory",
    "prepareRetrieval",
    "retrieveLanes",
    "preflightMemoryCard",
    "buildMemoryCard",
    "trimHistoryToContext",
    "confirmedWindows",
    "reconcileEvents",
    "loadCachedDocuments",
    "addText",
    "runScriptTail",
    "risuChatParser",
    "tokenizeChat",
];

function sourceName(url) {
    if (!url) return "";
    let file = url;
    try {
        if (url.startsWith("file://")) file = fileURLToPath(url);
    } catch {}
    const modules = file.lastIndexOf(`${path.sep}node_modules${path.sep}`);
    if (modules >= 0) {
        const rest = file.slice(modules + 14).split(path.sep);
        return `node_modules/${rest[0].startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0]}`;
    }
    if (file.startsWith(ROOT)) return path.relative(ROOT, file).split(path.sep).join("/");
    return file;
}

function analyzeProfile(profile) {
    const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
    const parent = new Map();
    for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
    const label = (node) => {
        const { functionName, url, lineNumber } = node.callFrame;
        const file = sourceName(url);
        return file ? `${functionName || "(anonymous)"} ${file}:${lineNumber + 1}` : functionName || "(anonymous)";
    };
    // A sample lasts until the next one.
    const times = [];
    let at = profile.startTime;
    for (const delta of profile.timeDeltas) times.push((at += delta));
    const selfByFunction = new Map();
    const selfByFile = new Map();
    const steps = new Map(NAMED_STEPS.map((name) => [name, { inclusiveMs: 0, first: null, last: null }]));
    let totalMs = 0;
    for (let i = 0; i < profile.samples.length; i++) {
        const next = i + 1 < times.length ? times[i + 1] : profile.endTime;
        const duration = Math.max(0, next - times[i]) / 1000;
        totalMs += duration;
        const leaf = nodes.get(profile.samples[i]);
        if (!leaf) continue;
        const key = label(leaf);
        selfByFunction.set(key, (selfByFunction.get(key) ?? 0) + duration);
        // V8's own entries are "(idle)", "(program)", "(garbage collector)"; other frames without a
        // source are native functions (postMessage, structuredClone, a statement's get).
        const name = leaf.callFrame.functionName;
        const file = sourceName(leaf.callFrame.url) || (name.startsWith("(") ? name : "(native)");
        selfByFile.set(file, (selfByFile.get(file) ?? 0) + duration);
        const seen = new Set();
        for (let id = leaf.id; id !== undefined; id = parent.get(id)) {
            const name = nodes.get(id).callFrame.functionName;
            if (!steps.has(name) || seen.has(name)) continue;
            seen.add(name);
            const step = steps.get(name);
            step.inclusiveMs += duration;
            const start = (times[i] - profile.startTime) / 1000;
            step.first ??= start;
            step.last = start + duration;
        }
    }
    const top = (map, n) =>
        [...map.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, n)
            .map(([name, value]) => ({ name, ms: value }));
    return {
        totalMs,
        functions: top(selfByFunction, 30),
        files: top(selfByFile, 20),
        steps: [...steps.entries()]
            .filter(([, step]) => step.first !== null)
            .map(([name, step]) => ({ name, ...step, spanMs: step.last - step.first })),
    };
}

// --- 5. a job -------------------------------------------------------------------------------------

async function api(url, init = {}) {
    const response = await context.app.request(url, init);
    let body = null;
    try {
        body = await response.json();
    } catch {}
    return { status: response.status, body };
}

async function chatState() {
    const { status, body } = await api("/api/resources/revisions");
    if (status !== 200) throw new Error(`GET /api/resources/revisions answered ${status}`);
    const chat = body.chats?.find((row) => row.characterId === CHARACTER_ID && row.id === CHAT_ID);
    if (!chat) throw new Error("The chat is not in the revision listing");
    return { epoch: body.epoch, revision: chat.revision };
}

function memoryTaskBusy() {
    const status = context.memoryTasks?.status?.({ chaId: CHARACTER_ID, chatId: CHAT_ID });
    return status?.state === "queued" || status?.state === "running";
}

async function settle() {
    const deadline = performance.now() + 30_000;
    while (performance.now() < deadline) {
        if (!context.generationJobs.chatBusy(CHARACTER_ID, CHAT_ID) && !memoryTaskBusy()) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

async function runJob(binding) {
    await settle();
    const { epoch, revision } = await chatState();
    const clientId = randomUUID();
    const before = Object.fromEntries(Object.entries(meters).map(([name, m]) => [name, m.snapshot()]));
    const missesBefore = extra.cacheMisses;
    const fetchStart = fetches.length;
    const stages = [];
    let firstProvider = null;
    let jobId = null;
    const t0 = performance.now();
    onProviderRequest = (record) => {
        firstProvider ??= record.at - t0;
        if (args.kind === "send" && jobId) queueMicrotask(() => context.generationJobs.abort(jobId, clientId));
    };
    const created = await api("/api/generations", {
        method: "POST",
        headers: { "content-type": "application/json", "x-resource-epoch": epoch },
        body: JSON.stringify({
            kind: args.kind,
            clientId,
            context: {
                characterId: CHARACTER_ID,
                chatId: CHAT_ID,
                presetId: binding.presetId,
                modelPresetId: binding.modelPresetId,
                personaId: binding.personaId,
                input: args.kind === "send" ? args.input : "",
                chatRevision: revision,
            },
        }),
    });
    if (created.status !== 200 || !created.body?.jobId) {
        return {
            refused: { status: created.status, error: created.body?.error ?? null, problems: created.body?.problems },
        };
    }
    jobId = created.body.jobId;
    let status = null;
    let lastStage = null;
    // The longest gap between two turns of this 1 ms polling loop: how long the thread was held.
    let lastTick = t0;
    let maxGap = 0;
    const deadline = t0 + TIMEOUT_MS;
    for (;;) {
        const entry = context.generationJobs.generationSnapshot().find((row) => row.jobId === jobId);
        if (entry?.stage && entry.stage !== lastStage) {
            lastStage = entry.stage;
            stages.push({ stage: entry.stage, atMs: performance.now() - t0 });
        }
        status = context.generationJobs.status(jobId, clientId);
        if (status?.state === "ended") break;
        if (performance.now() > deadline) {
            context.generationJobs.abort(jobId, clientId);
            status = { terminal: { type: "timeout" } };
            break;
        }
        await new Promise((resolve) => setTimeout(resolve, 1));
        const tick = performance.now();
        maxGap = Math.max(maxGap, tick - lastTick);
        lastTick = tick;
    }
    const wallMs = performance.now() - t0;
    onProviderRequest = null;
    const terminal = status?.terminal ?? {};
    const after = Object.fromEntries(Object.entries(meters).map(([name, m]) => [name, m.snapshot()]));
    const runFetches = fetches.slice(fetchStart);
    const hosts = {};
    for (const record of runFetches) {
        const key = `${record.host}${record.provider ? " (model)" : ""}${record.blocked ? " refused" : ""}`;
        hosts[key] ??= { calls: 0, ms: 0 };
        hosts[key].calls++;
        hosts[key].ms += record.ms;
    }
    return {
        wallMs,
        firstProviderMs: firstProvider,
        terminal: {
            type: terminal.type ?? null,
            reason: terminal.reason ?? null,
            status: terminal.status ?? null,
            stage: terminal.stage ?? null,
            code: terminal.code ?? null,
            ...(args.verbose && typeof terminal.message === "string" ? { message: terminal.message } : {}),
        },
        stages,
        meters: Object.fromEntries(Object.keys(after).map((name) => [name, diff(after[name], before[name])])),
        cacheMisses: extra.cacheMisses - missesBefore,
        fetches: hosts,
        loop: { maxMs: Math.max(maxGap, performance.now() - lastTick) },
    };
}

/** The stage phases of a run: from admission to the memory step, the step, and after it. */
function phases(run) {
    const memory = run.stages.find((entry) => entry.stage === "memory");
    const afterMemory = memory
        ? run.stages.find((entry) => entry.atMs > memory.atMs && entry.stage !== "memory")
        : null;
    const end = run.firstProviderMs ?? run.wallMs;
    return {
        beforeMemoryMs: memory ? memory.atMs : null,
        memoryMs: memory ? (afterMemory ? afterMemory.atMs : end) - memory.atMs : null,
        afterMemoryMs: afterMemory ? end - afterMemory.atMs : null,
    };
}

// --- main ----------------------------------------------------------------------------------------

const report = {
    conditions: {
        node: process.versions.node,
        cpus: os.cpus().length,
        platform: `${os.platform()} ${os.release()}`,
        commit: (() => {
            try {
                return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
            } catch {
                return null;
            }
        })(),
        kind: args.kind,
        network: args.network,
        tokenizerCaching: args["tokenizer-caching"] ?? "as stored",
        runs: RUNS,
        startedAt: new Date().toISOString(),
    },
};

const RUN_HEADERS = [
    "run",
    "wall",
    "to model request",
    "before memory",
    "memory",
    "after memory",
    "tokenizeChat calls / busy",
    "cache texts / ms / misses",
    "addText texts / busy",
    "query embeds calls / busy",
    "embedded texts / busy",
    "fetch calls / busy",
    "script worker calls / busy",
    "longest stall",
    "end",
];

/** Sets `providers.useTokenizerCaching` in the copy, before the server opens it. */
function setTokenizerCaching(on) {
    const db = new DatabaseSync(path.join(savePath, "data/resources.sqlite"));
    try {
        const changed = db
            .prepare(
                "UPDATE resources SET data = json_set(data, '$.useTokenizerCaching', json(?)) WHERE kind = 'providers' AND id = 'main'",
            )
            .run(on ? "true" : "false").changes;
        if (changed !== 1) throw new Error("The copy has no providers settings record");
    } finally {
        db.close();
    }
}

let exitCode = 0;
let phase = "starting";
try {
    print("# Send probe");
    print();
    phase = "copying the save";
    const copy = await prepareCopy();
    report.copy = copy;
    phase = "reading the copy";
    const shape = inspectCopy();
    report.chat = { messages: shape.messages, memory: shape.memory, settings: shape.settings, trashed: shape.trashed };
    report.vectors = inspectVectors();
    report.storedStageTimings = shape.stored;
    const c = report.conditions;
    print(
        `Conditions: commit ${c.commit ?? "unknown"}, Node ${c.node}, ${c.cpus} CPUs, ${c.platform}; kind ${c.kind}, ` +
            `network ${c.network}, ${c.runs} runs. Copy made in ${ms(copy.ms)} ms (${Object.entries(copy.copied)
                .map(([file, bytes]) => `${file} ${(bytes / 1048576).toFixed(1)} MiB`)
                .join(", ")}).`,
    );
    print();
    print("## The chat");
    print();
    table(
        ["what", "rows", "bytes"],
        [
            ["messages", shape.messages.count, shape.messages.bytes],
            ...Object.entries(shape.memory).map(([name, row]) => [`memory ${name}`, row.count, row.bytes]),
            ...Object.entries(report.vectors ?? {}).map(([name, count]) => [`vectors.sqlite ${name}`, count, ""]),
        ],
    );
    print(`Settings: ${JSON.stringify(shape.settings)}`);
    print();
    print("## Stage timings the server stored with the newest replies");
    print();
    if (shape.stored.length === 0) {
        print("No reply in this chat carries `generationInfo.stageTiming`.");
        print();
    } else {
        print(
            "stage1: assembly before the memory step (CBS over the chat, lore, every history entry's scripts " +
                "and token count); stage2: the memory step; stage3: the model request until the reply ended " +
                "(streaming included); stage4: after the reply (scripts, writes). The formatting and final " +
                "recount between stage2 and stage3 are in no stage. Milliseconds.",
        );
        print();
        const keys = ["stage1", "stage2", "stage3", "stage4"];
        table(
            ["", ...keys, "1+2", "input tokens"],
            [
                [
                    "median",
                    ...keys.map((key) => ms(median(shape.stored.map((row) => row[key])))),
                    ms(median(shape.stored.map((row) => (row.stage1 ?? 0) + (row.stage2 ?? 0)))),
                    median(shape.stored.map((row) => row.inputTokens)) ?? "",
                ],
                [
                    "max",
                    ...keys.map((key) => ms(Math.max(...shape.stored.map((row) => row[key] ?? 0)))),
                    ms(Math.max(...shape.stored.map((row) => (row.stage1 ?? 0) + (row.stage2 ?? 0)))),
                    "",
                ],
                ...shape.stored
                    .slice(0, 8)
                    .map((row) => [
                        row.at ?? "",
                        ...keys.map((key) => ms(row[key])),
                        ms((row.stage1 ?? 0) + (row.stage2 ?? 0)),
                        row.inputTokens ?? "",
                    ]),
            ],
        );
    }
    if (shape.trashed) throw new Error("The chat is in the trash");
    if (shape.binding.review) throw new Error("The chat's binding awaits confirmation; open it in the app first");

    if (args["tokenizer-caching"] !== undefined) {
        phase = "setting useTokenizerCaching on the copy";
        setTokenizerCaching(args["tokenizer-caching"] === "on");
        print(`useTokenizerCaching set to ${args["tokenizer-caching"] === "on"} on the copy (--tokenizer-caching).`);
        print();
    }

    phase = "loading the server modules";
    // This process hosts the copy. Keep its journal under the temporary save too.
    delete process.env.RISU_DIAGNOSTICS_DIR;
    delete process.env.RISU_DIAGNOSTICS_MAX_BYTES;
    const installed = await installPrototypeMeters();
    await import(pathToFileURL(path.join(ROOT, "server/src/v8Flags.ts")).href);
    const { createServerContext } = await import(pathToFileURL(path.join(ROOT, "server/src/app.ts")).href);
    phase = "building the server context";
    silenceServer();
    const bootStarted = performance.now();
    context = createServerContext({
        rootDir,
        savePath,
        authBypass: true,
        transformersNetwork: args.network === "none" ? "none" : "allow",
    });
    report.bootMs = performance.now() - bootStarted;
    const pool = context.scriptWorkers;
    installed.runScripts = wrap(pool, "runScripts", meters.runScripts);
    installed.regex = wrap(pool, "regex", meters.regex);
    installed.runLua = wrap(pool, "runLua", meters.runLua);
    report.installed = installed;

    const runs = [];
    report.runs = runs;
    try {
        for (let i = 0; i < RUNS; i++) {
            phase = `run ${i + 1}`;
            const run = await runJob(shape.binding);
            if (run.refused) throw new Error(`The job was refused: ${JSON.stringify(run.refused)}`);
            phase = `run ${i + 1}'s phases`;
            runs.push({ ...run, phases: phases(run) });
        }
    } finally {
        restoreConsole();
        if (runs.length > 0) printRuns(runs, installed);
    }

    if (!args["no-profile"]) {
        phase = "the profiled run";
        silenceServer();
        const session = new Session();
        session.connect();
        let raw;
        let run;
        try {
            await session.post("Profiler.enable");
            await session.post("Profiler.setSamplingInterval", { interval: 250 });
            await session.post("Profiler.start");
            run = await runJob(shape.binding);
            ({ profile: raw } = await session.post("Profiler.stop"));
        } finally {
            session.disconnect();
            restoreConsole();
        }
        phase = "saving the profile";
        mkdirSync(OUT, { recursive: true });
        writeFileSync(path.join(OUT, "cpu.cpuprofile"), JSON.stringify(raw));
        phase = "analyzing the profile";
        const profile = { run: { ...run, phases: phases(run) }, ...analyzeProfile(raw) };
        report.profile = profile;
        phase = "printing the profile";
        printProfile(profile);
    }
    if (suppressed > 0) print(`${suppressed} server console lines were suppressed (--verbose shows them).`);
} catch (error) {
    restoreConsole();
    exitCode = 1;
    print();
    print(
        `Probe failed during ${phase}: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
    );
    // Stack frames only: function names and source paths, never data.
    const frames =
        error instanceof Error && typeof error.stack === "string"
            ? error.stack
                  .split("\n")
                  .filter((line) => line.trimStart().startsWith("at "))
                  .slice(0, 20)
            : [];
    if (frames.length > 0) {
        print();
        print("```");
        for (const frame of frames) print(frame.trim());
        print("```");
    }
    report.error = {
        phase,
        name: error instanceof Error ? error.name : null,
        message: error instanceof Error ? error.message : String(error),
        frames,
    };
} finally {
    restoreConsole();
    if (context) {
        silenceServer();
        try {
            await context.dispose();
        } catch {}
        restoreConsole();
    }
    mkdirSync(OUT, { recursive: true });
    writeFileSync(path.join(OUT, "report.md"), `${lines.join("\n")}\n`);
    writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 2));
    if (args.keep) {
        realConsole.log(`The copy is kept at ${WORK}.`);
    } else {
        if (unlinkAll()) {
            rmSync(WORK, { recursive: true, force: true });
        } else {
            realConsole.log(`A link in the copy could not be removed, so the copy is left at ${WORK}.`);
        }
    }
    realConsole.log(`Report written to ${OUT}.`);
}
process.exit(exitCode);

// --- report sections -----------------------------------------------------------------------------

function printRuns(runs, installed) {
    print("## Probe runs");
    print();
    print(
        `Server context built in ${ms(report.bootMs)} ms. Run 1 is cold (tokenizer workers, script workers and a ` +
            "local embedding model start on first use); the median is over the later runs. Stage phases come from " +
            "polling the job's stage every millisecond, so a boundary inside a long synchronous stretch is seen late; " +
            "the profile's steps below are exact. Overlapping calls count once in busy times. Milliseconds.",
    );
    print();
    const warm = runs.slice(1);
    table(RUN_HEADERS, [
        ...runs.map((run, i) => runRow(String(i + 1), run)),
        ...(warm.length > 0 ? [runRow("median 2..", medianRun(warm))] : []),
    ]);
    const hostRows = new Map();
    for (const run of runs) {
        for (const [host, value] of Object.entries(run.fetches)) {
            const entry = hostRows.get(host) ?? { calls: 0, ms: 0 };
            entry.calls += value.calls;
            entry.ms += value.ms;
            hostRows.set(host, entry);
        }
    }
    if (hostRows.size > 0) {
        print("Outbound requests over all timed runs (time to the response headers):");
        print();
        table(
            ["host", "calls", "total ms"],
            [...hostRows.entries()].map(([host, value]) => [host, value.calls, ms(value.ms)]),
        );
    }
    const missing = Object.entries(installed)
        .filter(([, ok]) => !ok)
        .map(([name]) => name);
    if (missing.length > 0) print(`Not instrumented (the method was not found): ${missing.join(", ")}.\n`);
}

function printProfile(profile) {
    print("## Main thread profile (one more run)");
    print();
    table(RUN_HEADERS, [runRow("profiled", profile.run)]);
    print(
        `Sampled every 0.25 ms over ${ms(profile.totalMs)} ms. "(idle)" is the main thread waiting: on the ` +
            "tokenizer worker, the script workers, the network, or a timer. Worker threads are not in this " +
            "profile; their waiting shows in the busy columns above. Open cpu.cpuprofile in Chrome DevTools " +
            "(Performance, load profile) or speedscope for the flame chart.",
    );
    print();
    print("Named steps (inclusive: the step and what it calls, on this thread; span: its first to last sample):");
    print();
    table(
        ["step", "inclusive ms", "span ms", "from ms", "to ms"],
        profile.steps.map((step) => [step.name, ms(step.inclusiveMs), ms(step.spanMs), ms(step.first), ms(step.last)]),
    );
    print("Self time by file:");
    print();
    table(
        ["file", "self ms"],
        profile.files.map((entry) => [entry.name, ms(entry.ms)]),
    );
    print("Self time by function:");
    print();
    table(
        ["function", "self ms"],
        profile.functions.map((entry) => [entry.name, ms(entry.ms)]),
    );
}

function runRow(label, run) {
    const workers = ["runScripts", "regex", "runLua"];
    return [
        label,
        ms(run.wallMs),
        ms(run.firstProviderMs),
        ms(run.phases.beforeMemoryMs),
        ms(run.phases.memoryMs),
        ms(run.phases.afterMemoryMs),
        `${run.meters.tokenizeChat.calls} / ${ms(run.meters.tokenizeChat.busyMs)}`,
        `${run.meters.loadCachedDocuments.items} / ${ms(run.meters.loadCachedDocuments.ms)} / ${run.cacheMisses}`,
        `${run.meters.addText.items} / ${ms(run.meters.addText.busyMs)}`,
        `${run.meters.getCachedQueries.calls} / ${ms(run.meters.getCachedQueries.busyMs)}`,
        `${run.meters.getEmbeds.items} / ${ms(run.meters.getEmbeds.busyMs)}`,
        `${run.meters.fetch.calls} / ${ms(run.meters.fetch.busyMs)}`,
        `${workers.reduce((sum, name) => sum + run.meters[name].calls, 0)} / ${ms(
            workers.reduce((sum, name) => sum + run.meters[name].busyMs, 0),
        )}`,
        ms(run.loop.maxMs),
        [run.terminal.type, run.terminal.reason, run.terminal.stage, run.terminal.code].filter(Boolean).join(" "),
    ];
}

function medianRun(list) {
    const pick = (get) => median(list.map(get));
    const meterMedian = (name) => ({
        calls: pick((run) => run.meters[name].calls),
        items: pick((run) => run.meters[name].items),
        ms: pick((run) => run.meters[name].ms),
        busyMs: pick((run) => run.meters[name].busyMs),
    });
    return {
        wallMs: pick((run) => run.wallMs),
        firstProviderMs: pick((run) => run.firstProviderMs),
        phases: {
            beforeMemoryMs: pick((run) => run.phases.beforeMemoryMs),
            memoryMs: pick((run) => run.phases.memoryMs),
            afterMemoryMs: pick((run) => run.phases.afterMemoryMs),
        },
        meters: Object.fromEntries(Object.keys(meters).map((name) => [name, meterMedian(name)])),
        cacheMisses: pick((run) => run.cacheMisses),
        loop: { maxMs: pick((run) => run.loop.maxMs) },
        terminal: {},
    };
}
