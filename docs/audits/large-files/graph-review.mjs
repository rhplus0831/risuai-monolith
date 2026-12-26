import ts from "typescript";
import path from "node:path";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";

const jsonOutput = process.argv.includes("--json");
const measure =
    process.argv.includes("--measure") ||
    jsonOutput ||
    existsSync("server/src/prompt/memory/limits.ts") ||
    existsSync("src/ts/hash.ts");
const files = execFileSync(
    "git",
    ["ls-files", ...(measure ? ["--cached", "--others", "--exclude-standard"] : []), "src", "server", "shared"],
    { encoding: "utf8" },
)
    .trim()
    .split("\n")
    .filter((f) => /\.(ts|js|mjs|cjs|svelte)$/.test(f) && !f.startsWith("src/ts/rpack/"));
const production = new Set(
    files.filter((f) => !/(\/tests\/|\/fixtures\/|^src\/lang\/|\.d\.ts$|\.(test|spec)\.)/.test(f)),
);
const all = new Set(files);
const edges = [];
const skipped = [];
const parseErrors = [];
const unresolved = new Set();
for (const file of files) {
    let src = readFileSync(file, "utf8");
    if (file.endsWith(".svelte"))
        src = Array.from(src.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g), (m) => m[1]).join("\n");
    const ast = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    if (ast.parseDiagnostics.length) parseErrors.push(file);
    function visit(n) {
        let spec, kind;
        if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) {
            spec = n.moduleSpecifier;
            const clause = n.importClause ?? n.exportClause;
            const bindings = clause?.namedBindings?.elements ?? clause?.elements;
            const typeOnly =
                n.isTypeOnly ||
                clause?.isTypeOnly ||
                (!clause?.name && bindings?.length && bindings.every((e) => e.isTypeOnly));
            kind = typeOnly ? "type" : "static";
        } else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
            spec = n.arguments[0];
            kind = "dynamic";
        } else if (ts.isImportTypeNode(n)) {
            spec = n.argument?.literal;
            kind = "type";
        }
        if (spec && !ts.isStringLiteralLike(spec)) skipped.push(file);
        if (spec && ts.isStringLiteralLike(spec)) {
            const s = spec.text;
            if (s.startsWith(".") || s.startsWith("src/")) {
                const p = s.startsWith(".") ? path.posix.join(path.posix.dirname(file), s) : s;
                const to = [
                    p,
                    p + ".ts",
                    p + ".js",
                    p + ".svelte",
                    p + "/index.ts",
                    p + "/index.js",
                    p.replace(/\.js$/, ".ts"),
                ].find((x) => all.has(x));
                if (to) edges.push([file, to, kind]);
                else unresolved.add(p);
            }
        }
        ts.forEachChild(n, visit);
    }
    visit(ast);
}
function graph(mode, changes = []) {
    const g = new Map([...production].map((f) => [f, new Set()]));
    for (const [a, b, k] of edges)
        if (g.has(a) && g.has(b) && (mode === "all" || k === "static" || (mode === "value" && k === "dynamic")))
            g.get(a).add(b);
    for (const [a, b, add] of changes) {
        if (!g.has(a)) g.set(a, new Set());
        if (!g.has(b)) g.set(b, new Set());
        if (add) g.get(a).add(b);
        else if (!g.get(a).delete(b)) throw Error(a + " -> " + b);
    }
    return g;
}
function scc(g) {
    const num = new Map(),
        low = new Map(),
        stack = [],
        active = new Set(),
        out = [];
    function visit(a) {
        num.set(a, num.size);
        low.set(a, num.get(a));
        stack.push(a);
        active.add(a);
        for (const b of g.get(a)) {
            if (!num.has(b)) {
                visit(b);
                low.set(a, Math.min(low.get(a), low.get(b)));
            } else if (active.has(b)) low.set(a, Math.min(low.get(a), num.get(b)));
        }
        if (num.get(a) === low.get(a)) {
            const c = [];
            let b;
            do {
                b = stack.pop();
                active.delete(b);
                c.push(b);
            } while (a !== b);
            if (c.length > 1) out.push(c.sort());
        }
    }
    for (const a of g.keys()) if (!num.has(a)) visit(a);
    return out.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
}
function routePath(g, a, b) {
    if (!g.has(a) || !g.has(b)) return "missing";
    const q = [[a]],
        seen = new Set([a]);
    for (const p of q)
        for (const next of g.get(p.at(-1))) {
            if (next === b) return [...p, next];
            if (!seen.has(next)) {
                seen.add(next);
                q.push([...p, next]);
            }
        }
    return null;
}
function route(g, a, b) {
    const p = routePath(g, a, b);
    if (p === "missing") return "missing";
    return p ? p.join(" → ") : "none";
}
function countLines(source) {
    const text = source.toString("utf8");
    if (!text.length) return 0;
    return text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
}
// Measure the actual tree, including new modules before staging. No simulated edges.
if (measure) {
    if (parseErrors.length) throw Error(parseErrors.join(", "));
    const modeAllows = {
        static: new Set(["static"]),
        value: new Set(["static", "dynamic"]),
        all: new Set(["static", "dynamic", "type"]),
    };
    const kindOrder = ["static", "dynamic", "type"];
    const prodEdgeKinds = new Map();
    const edgesByKind = { static: new Set(), dynamic: new Set(), type: new Set() };
    for (const [a, b, k] of edges) {
        if (!production.has(a) || !production.has(b)) continue;
        const key = `${a}\0${b}`;
        if (!prodEdgeKinds.has(key)) prodEdgeKinds.set(key, new Set());
        prodEdgeKinds.get(key).add(k);
        edgesByKind[k].add(key);
    }
    const graphs = {
        static: graph("static"),
        value: graph("value"),
        all: graph("all"),
    };
    const sccs = {
        static: scc(graphs.static),
        value: scc(graphs.value),
        all: scc(graphs.all),
    };
    const nonliteralProd = [...new Set(skipped.filter((f) => production.has(f)))].sort();
    const unresolvedList = [...unresolved].sort();
    const edgeTotal = (g) => [...g.values()].reduce((sum, set) => sum + set.size, 0);
    const activeKinds = (a, b, mode) => {
        const set = prodEdgeKinds.get(`${a}\0${b}`);
        return kindOrder.filter((k) => modeAllows[mode].has(k) && set?.has(k));
    };
    const formatRoute = (mode, a, b) => {
        const p = routePath(graphs[mode], a, b);
        if (p === "missing") return "missing";
        if (!p) return "none";
        let out = p[0];
        for (let i = 0; i < p.length - 1; i++) {
            const kinds = activeKinds(p[i], p[i + 1], mode);
            const arrow = kinds.includes("static")
                ? " → "
                : kinds.includes("dynamic")
                  ? " -[dynamic]-> "
                  : " -[type]-> ";
            out += arrow + p[i + 1];
        }
        return out;
    };
    const internalEdgeBreakdown = (group, mode) => {
        const set = new Set(group);
        const counts = { static: 0, dynamic: 0, type: 0 };
        const pairs = { static: 0, dynamic: 0, type: 0 };
        for (const a of group) {
            for (const b of graphs[mode].get(a)) {
                if (!set.has(b)) continue;
                const kinds = activeKinds(a, b, mode);
                for (const k of kinds) counts[k]++;
                if (kinds.includes("static")) pairs.static++;
                else if (kinds.includes("dynamic")) pairs.dynamic++;
                else if (kinds.includes("type")) pairs.type++;
            }
        }
        return { counts, primaryPairs: pairs };
    };
    const reachable = (g, start) => {
        const seen = new Set([start]);
        for (const file of seen) for (const next of g.get(file)) seen.add(next);
        return seen.size;
    };
    const incomingCount = (g, file) => [...g.values()].filter((set) => set.has(file)).length;
    const prefix = "server/src/prompt/";
    const memory = prefix + "memory/";
    const structured = memory + "structured/";
    const data = "server/src/data/";
    const llm = "server/src/llm/";
    const storage = "src/ts/storage/";
    const targetAreas = {
        prompt: [
            prefix + "assemble.ts",
            prefix + "runner.ts",
            memory + "memoryTasks.ts",
            memory + "limits.ts",
            memory + "jobHost.ts",
            structured + "chapters.ts",
            structured + "compactPreview.ts",
            structured + "flushJob.ts",
            structured + "rebuild.ts",
            structured + "recordJob.ts",
            structured + "testRun.ts",
            structured + "threadReview.ts",
        ],
        data: [
            data + "resourceStore.ts",
            data + "chatStore.ts",
            data + "memoryStore.ts",
            data + "checkpointStore.ts",
            data + "chats.ts",
            data + "dataHealth.ts",
            data + "snapshots.ts",
            data + "storePrimitives.ts",
            data + "memory/schema.ts",
        ],
        llm: [llm + "request.ts", llm + "shared.ts", llm + "openAI/requests.ts", llm + "openAI/responses.ts"],
    };
    const targetAreaHits = Object.fromEntries(
        Object.entries(targetAreas).map(([area, areaFiles]) => {
            const areaSet = new Set(areaFiles);
            return [
                area,
                Object.fromEntries(
                    ["static", "value", "all"].map((mode) => [
                        mode,
                        sccs[mode]
                            .map((group, index) => ({
                                index: index + 1,
                                size: group.length,
                                members: group,
                                intersecting: group.filter((f) => areaSet.has(f)),
                                internalEdges: internalEdgeBreakdown(group, mode),
                            }))
                            .filter((entry) => entry.intersecting.length > 0),
                    ]),
                ),
            ];
        }),
    );
    const trackedFiles = [
        // Pilots
        memory + "memoryTasks.ts",
        memory + "limits.ts",
        "src/ts/parser/parser.svelte.ts",
        "src/ts/hash.ts",
        storage + "journalRecovery.ts",
        storage + "resourceSync.svelte.ts",
        storage + "recoveryDecisions.ts",
        storage + "sameJson.ts",
        // Plan 1 - Prompt
        prefix + "assemble.ts",
        prefix + "runner.ts",
        memory + "jobHost.ts",
        memory + "host.ts",
        memory + "memoryTaskHost.ts",
        structured + "chapters.ts",
        structured + "compactPreview.ts",
        structured + "flushJob.ts",
        structured + "rebuild.ts",
        structured + "recordJob.ts",
        structured + "testRun.ts",
        structured + "threadReview.ts",
        "server/src/routes/structuredMemory.ts",
        "shared/prompt/chatTokens.ts",
        // Plan 1 - Data
        data + "resourceStore.ts",
        data + "chatStore.ts",
        data + "memoryStore.ts",
        data + "checkpointStore.ts",
        data + "checkpointService.ts",
        data + "chats.ts",
        data + "dataHealth.ts",
        data + "snapshots.ts",
        data + "chatHistoryStore.ts",
        data + "storePrimitives.ts",
        data + "memory/schema.ts",
        // Plan 1 - LLM
        llm + "request.ts",
        llm + "shared.ts",
        llm + "openAI/requests.ts",
        llm + "openAI/responses.ts",
    ];
    const fileMetrics = [];
    for (const file of trackedFiles) {
        if (!graphs.static.has(file)) continue;
        const source = readFileSync(file);
        fileMetrics.push({
            file,
            lines: countLines(source),
            bytes: source.length,
            staticIn: incomingCount(graphs.static, file),
            staticOut: graphs.static.get(file).size,
            valueIn: incomingCount(graphs.value, file),
            valueOut: graphs.value.get(file).size,
            allIn: incomingCount(graphs.all, file),
            allOut: graphs.all.get(file).size,
            staticReachable: reachable(graphs.static, file),
        });
    }
    const routeChecks = [
        // Pilot routes
        ["pilot", prefix + "assemble.ts", memory + "memoryTasks.ts"],
        ["pilot", structured + "recordJob.ts", memory + "memoryTasks.ts"],
        ["pilot", structured + "rebuild.ts", memory + "memoryTasks.ts"],
        ["pilot", "src/ts/characterCards.ts", "src/ts/parser/parser.svelte.ts"],
        ["pilot", "src/ts/globalApi.svelte.ts", "src/ts/parser/parser.svelte.ts"],
        // Prompt cycle routes
        ["prompt", prefix + "runner.ts", structured + "recordJob.ts"],
        ["prompt", structured + "recordJob.ts", prefix + "runner.ts"],
        ["prompt", prefix + "runner.ts", prefix + "assemble.ts"],
        ["prompt", prefix + "assemble.ts", prefix + "runner.ts"],
        ["prompt", memory + "memoryTasks.ts", prefix + "assemble.ts"],
        ["prompt", structured + "chapters.ts", prefix + "runner.ts"],
        ["prompt", structured + "rebuild.ts", prefix + "runner.ts"],
        ["prompt", structured + "testRun.ts", prefix + "runner.ts"],
        ["prompt", structured + "flushJob.ts", prefix + "runner.ts"],
        ["prompt", structured + "compactPreview.ts", prefix + "runner.ts"],
        ["prompt", structured + "threadReview.ts", prefix + "runner.ts"],
        ["prompt", "server/src/routes/structuredMemory.ts", prefix + "runner.ts"],
        ["prompt", memory + "jobHost.ts", prefix + "runner.ts"],
        ["prompt", memory + "jobHost.ts", prefix + "assemble.ts"],
        ["prompt", memory + "jobHost.ts", memory + "memoryTasks.ts"],
        ["prompt", memory + "limits.ts", memory + "memoryTasks.ts"],
        // Data cycle routes
        ["data", data + "resourceStore.ts", data + "chatStore.ts"],
        ["data", data + "chatStore.ts", data + "resourceStore.ts"],
        ["data", data + "resourceStore.ts", data + "memoryStore.ts"],
        ["data", data + "memoryStore.ts", data + "resourceStore.ts"],
        ["data", data + "resourceStore.ts", data + "checkpointStore.ts"],
        ["data", data + "checkpointStore.ts", data + "resourceStore.ts"],
        ["data", data + "chatStore.ts", data + "memoryStore.ts"],
        ["data", data + "memoryStore.ts", data + "chatStore.ts"],
        ["data", data + "checkpointStore.ts", data + "chatStore.ts"],
        ["data", data + "checkpointStore.ts", data + "memoryStore.ts"],
        ["data", data + "chats.ts", data + "resourceStore.ts"],
        ["data", data + "dataHealth.ts", data + "resourceStore.ts"],
        ["data", data + "snapshots.ts", data + "resourceStore.ts"],
        ["data", data + "storePrimitives.ts", data + "resourceStore.ts"],
        ["data", data + "storePrimitives.ts", data + "chatStore.ts"],
        ["data", data + "memory/schema.ts", data + "chatStore.ts"],
        ["data", data + "memory/schema.ts", data + "memoryStore.ts"],
        // LLM cycle routes
        ["llm", llm + "request.ts", llm + "openAI/responses.ts"],
        ["llm", llm + "openAI/responses.ts", llm + "request.ts"],
        ["llm", llm + "request.ts", llm + "openAI/requests.ts"],
        ["llm", llm + "openAI/requests.ts", llm + "request.ts"],
        ["llm", llm + "openAI/requests.ts", llm + "openAI/responses.ts"],
        ["llm", llm + "openAI/responses.ts", llm + "openAI/requests.ts"],
        ["llm", llm + "shared.ts", llm + "request.ts"],
        ["llm", llm + "shared.ts", llm + "openAI/requests.ts"],
        ["llm", llm + "shared.ts", llm + "openAI/responses.ts"],
        // Residual non-targeted server routes
        ["residual", llm + "requests.ts", "server/src/jobs/generationJobs.ts"],
        ["residual", "server/src/jobs/generationJobs.ts", llm + "requests.ts"],
        ["residual", "server/src/routes/structuredMemory.ts", structured + "writer.ts"],
        ["residual", structured + "writer.ts", "server/src/routes/structuredMemory.ts"],
        ["residual", data + "chatHistoryStore.ts", "server/src/routes/storage.ts"],
        ["residual", data + "kinds.ts", "server/src/routes/storage.ts"],
        ["residual", data + "kinds.ts", data + "resourceStore.ts"],
        ["residual", structured + "dynamicItems.ts", structured + "retrieve.ts"],
        ["residual", structured + "retrieve.ts", structured + "dynamicItems.ts"],
    ].map(([group, from, to]) => ({
        group,
        from,
        to,
        static: formatRoute("static", from, to),
        value: formatRoute("value", from, to),
        all: formatRoute("all", from, to),
    }));
    const report = {
        scannedFiles: files.length,
        productionModules: graphs.static.size,
        parseErrors,
        nonliteralProduction: nonliteralProd,
        unresolved: unresolvedList,
        directedEdges: {
            byKind: {
                static: edgesByKind.static.size,
                dynamic: edgesByKind.dynamic.size,
                type: edgesByKind.type.size,
            },
            byMode: {
                static: edgeTotal(graphs.static),
                value: edgeTotal(graphs.value),
                all: edgeTotal(graphs.all),
            },
        },
        sccs: Object.fromEntries(
            ["static", "value", "all"].map((mode) => [
                mode,
                sccs[mode].map((group, index) => ({
                    index: index + 1,
                    size: group.length,
                    members: group,
                    internalEdges: internalEdgeBreakdown(group, mode),
                })),
            ]),
        ),
        targetAreas: targetAreaHits,
        fileMetrics,
        routes: routeChecks,
    };
    if (jsonOutput) {
        console.log(JSON.stringify(report, null, 2));
        process.exit(0);
    }
    const fmtSizes = (mode) => `${sccs[mode].length} [${sccs[mode].map((g) => g.length).join(",")}]`;
    console.log(
        `Scanned files ${report.scannedFiles} | Production modules ${report.productionModules} | ` +
            `Parse errors ${parseErrors.length} | Nonliteral production ${nonliteralProd.length} | ` +
            `Unresolved ${unresolvedList.length}`,
    );
    console.log(
        `Production directed edges: static ${report.directedEdges.byKind.static}, ` +
            `dynamic ${report.directedEdges.byKind.dynamic}, type ${report.directedEdges.byKind.type} ` +
            `(mode totals: static ${report.directedEdges.byMode.static}, ` +
            `value ${report.directedEdges.byMode.value}, all ${report.directedEdges.byMode.all})`,
    );
    console.log(`SCCs: static ${fmtSizes("static")} | value ${fmtSizes("value")} | all ${fmtSizes("all")}`);
    if (nonliteralProd.length) console.log(`Nonliteral production: ${nonliteralProd.join(", ")}`);
    if (unresolvedList.length) console.log(`Unresolved specifiers: ${unresolvedList.join(", ")}`);
    for (const mode of ["static", "value", "all"]) {
        console.log(`\n=== SCC membership (${mode}: ${fmtSizes(mode)}) ===`);
        for (const entry of report.sccs[mode]) {
            const p = entry.internalEdges.primaryPairs;
            const edgeNote =
                mode === "static"
                    ? `static=${p.static}`
                    : mode === "value"
                      ? `static=${p.static}, dynamic-only=${p.dynamic}`
                      : `static=${p.static}, dynamic-only=${p.dynamic}, type-only=${p.type}`;
            console.log(`#${entry.index} (${entry.size} files; internal edges: ${edgeNote})`);
            console.log(`  ${entry.members.join(", ")}`);
        }
    }
    console.log("\n=== Target server areas (prompt, data, llm) ===");
    for (const [area, byMode] of Object.entries(report.targetAreas)) {
        for (const mode of ["static", "value", "all"]) {
            const hits = byMode[mode];
            if (!hits.length) {
                console.log(`${area} [${mode}]: none`);
            } else {
                for (const h of hits) {
                    const p = h.internalEdges.primaryPairs;
                    console.log(
                        `${area} [${mode}]: SCC #${h.index} (size ${h.size}; ` +
                            `static=${p.static}, dynamic-only=${p.dynamic}, type-only=${p.type}) -> ` +
                            `${h.intersecting.join(", ")}`,
                    );
                }
            }
        }
    }
    console.log("\n=== Tracked file metrics ===");
    for (const m of fileMetrics) {
        console.log(
            `${m.file} lines=${m.lines} bytes=${m.bytes} ` +
                `static(in=${m.staticIn},out=${m.staticOut},reach=${m.staticReachable}) ` +
                `value(in=${m.valueIn},out=${m.valueOut}) all(in=${m.allIn},out=${m.allOut})`,
        );
    }
    console.log("\n=== Directed routes (static | value | all) ===");
    for (const r of routeChecks) {
        console.log(`[${r.group}] ${r.from} -> ${r.to}`);
        console.log(`  static: ${r.static}`);
        if (r.value !== r.static) console.log(`  value : ${r.value}`);
        if (r.all !== r.value) console.log(`  all   : ${r.all}`);
    }
    process.exit(0);
}

const targets = new Set(
    readdirSync("docs/audits/large-files/targets")
        .filter((f) => f.endsWith(".md"))
        .map((f) =>
            f
                .slice(0, -3)
                .replaceAll("__", "/")
                .replace(/\/(ts|svelte)$/, ".$1")
                .replace(/\/svelte\.ts$/, ".svelte.ts"),
        ),
);
console.log(
    "files, production, targets, missing targets",
    files.length,
    production.size,
    targets.size,
    [...targets].filter((f) => !production.has(f)),
);
console.log(
    "unresolved",
    [...unresolved],
    "nonliteral production",
    skipped.filter((f) => production.has(f)),
    "parseErrors",
    parseErrors,
);
for (const mode of ["static", "value", "all"]) {
    const g = graph(mode);
    const groups = scc(g);
    console.log(
        mode,
        groups.map((c) => c.length),
        [...targets].reduce((n, f) => n + [...g.get(f)].filter((t) => targets.has(t)).length, 0),
    );
    if (mode === "static") console.log(groups);
    if (mode === "all")
        console.log(
            "target counts",
            [...targets].map((f) => [
                f,
                [...targets].filter((x) => g.get(x).has(f)).length,
                [...g.get(f)].filter((x) => targets.has(x)).length,
            ]),
        );
}
const d = "server/src/data/",
    p = "server/src/prompt/",
    m = p + "memory/",
    s = m + "structured/",
    l = "server/src/llm/",
    c = "src/ts/",
    q = c + "process/",
    t = c + "storage/",
    j = "server/src/jobs/",
    r = "server/src/routes/";
const rs = d + "resourceStore.ts",
    cs = d + "chatStore.ts",
    ms = d + "memoryStore.ts",
    pr = d + "storePrimitives.ts",
    schema = d + "memory/schema.ts",
    cp = d + "checkpointStore.ts";
const runner = p + "runner.ts",
    task = m + "memoryTasks.ts",
    lim = m + "limits.ts",
    host = m + "jobHost.ts",
    rec = s + "recordJob.ts",
    assemble = p + "assemble.ts",
    routeSM = r + "structuredMemory.ts";
const req = l + "request.ts",
    o = l + "openAI/requests.ts",
    res = l + "openAI/responses.ts",
    gen = j + "generationJobs.ts",
    failure = j + "jobFailure.ts",
    llm = l + "requests.ts",
    writer = s + "writer.ts",
    settings = s + "writerSettings.ts";
const card = c + "characterCards.ts",
    api = c + "globalApi.svelte.ts",
    parser = c + "parser/parser.svelte.ts",
    hash = c + "hash.ts",
    store = t + "chatStore.svelte.ts",
    journal = t + "journalRecovery.ts",
    notice = "src/lib/Others/ReloadNotice.svelte",
    labels = t + "chatNoticeLabels.ts",
    sc = q + "serverCommands.ts",
    status = q + "chatStatus.svelte.ts",
    follow = q + "followedJobs.ts",
    sm = q + "structuredMemory.svelte.ts",
    alert = c + "alert.ts";
const add = (a, ...bs) => bs.map((b) => [a, b, true]);
const move = (a, b, ...from) => from.flatMap((x) => [[x, a], ...add(x, b)]);
// Model value imports only. Retain facade exports and unrelated imports.
const data = [
    ...move(rs, pr, cs, ms, cp, d + "chats.ts", d + "dataHealth.ts", d + "snapshots.ts"),
    ...move(cs, pr, ms, cp),
    ...add(rs, pr),
    ...add(pr, "shared/resources.ts"),
    ...add(cs, schema),
    ...add(ms, schema),
];
const limits = move(task, lim, assemble, rec, s + "rebuild.ts");
const jobs = [
    ...move(
        runner,
        host,
        rec,
        routeSM,
        ...["testRun", "chapters", "rebuild", "flushJob", "compactPreview", "threadReview"].map((n) => s + n + ".ts"),
    ),
    ...add(runner, host),
    ...add(
        host,
        j + "jobScope.ts",
        j + "runSetup.ts",
        p + "triggers.ts",
        l + "settings.ts",
        "shared/chatMemory.ts",
        "shared/structuredMemory.ts",
        "shared/prompt/chatTokens.ts",
        "shared/llm.ts",
    ),
];
const cap = [...move(req, l + "shared.ts", res), ...add(l + "shared.ts", "shared/llm/request.ts")];
const openai = [[o, res], ...add(req, res)];
const fail = [...move(gen, failure, llm), ...add(gen, failure)];
const adopt = [...move(writer, settings, routeSM), ...add(writer, settings), ...add(settings, s + "adopt.ts")];
const hashes = [...move(parser, hash, card, api), ...add(parser, hash)];
const notices = [
    ...add(store, labels),
    ...add(journal, labels),
    ...add(labels, t + "records.svelte.ts", "shared/llm/responseChecks.ts", "shared/notifications.ts"),
];
const followed = [...add(sc, follow), ...add(status, follow)];
const warning = [[sm, alert]];
// Each scenario starts with the original graph. Wave combines all nine edits.
const wave = [
    ...data,
    ...limits,
    ...jobs,
    ...cap,
    ...openai,
    ...fail,
    ...adopt,
    ...hashes,
    ...notices,
    ...followed,
    ...warning,
];
function check(name, changes, pairs = [], mode = "static") {
    const g = graph(mode, changes);
    const groups = scc(g);
    console.log(name, groups.map((c) => c.length).join(","), pairs.map(([a, b]) => route(g, a, b)).join(" | "));
}
check(
    "data-primitives",
    data.filter(([a, b]) => b !== schema),
);
check("data", data, [
    [cs, rs],
    [ms, rs],
    [rs, cs],
    [rs, cp],
]);
check("limits", limits, [
    [runner, rec],
    [rec, runner],
]);
check("host", jobs, [
    [runner, rec],
    [rec, runner],
]);
check(
    "both",
    [...limits, ...jobs],
    [
        [rec, runner],
        [runner, rec],
    ],
);
check("cap", cap, [[res, req]]);
check("openai", openai, [
    [res, req],
    [req, res],
]);
check("llm", [...cap, ...openai], [[res, req]]);
check("failure", fail, [
    [llm, gen],
    [gen, llm],
]);
check("adopt", adopt, [
    [routeSM, writer],
    [writer, routeSM],
]);
check("hash", hashes, [
    [card, parser],
    [api, parser],
]);
check("notice", notices, [
    [journal, store],
    [notice, store],
    [labels, store],
]);
check("followed", followed, [
    [status, sc],
    [sc, status],
]);
check(
    "warning",
    warning,
    [
        [sm, alert],
        [alert, sm],
    ],
    "value",
);
check(
    "wave-static",
    wave.filter(([a]) => a !== sm),
    [
        [card, parser],
        [api, parser],
        [journal, store],
        [notice, store],
        [status, sc],
    ],
);
check(
    "wave-value",
    wave,
    [
        [sm, alert],
        [card, parser],
        [api, parser],
    ],
    "value",
);
check("followed+readChatAgain", [...followed, [status, sc]]);
check("wave+readChatAgain", [...wave.filter(([a]) => a !== sm), [status, sc]]);
check("wave-value+readChatAgain", [...wave, [status, sc]], [[sm, alert]], "value");
check("extra cuts", [...wave, [status, sc], [t + "serverAuth.ts", alert]], [[sm, alert]], "value");
for (const file of ["shared/structuredMemory.ts", "shared/promptCacheDiff.ts", assemble, store, runner]) {
    const inbound = edges.filter(([, b]) => b === file);
    console.log(
        file,
        ["static", "value", "all"].map(
            (k) =>
                new Set(
                    inbound
                        .filter(
                            ([a, , t]) =>
                                production.has(a) &&
                                (k === "all" || t === "static" || (k === "value" && t === "dynamic")),
                        )
                        .map(([a]) => a),
                ).size,
        ),
        new Set(inbound.filter(([a]) => a.includes("/fixtures/")).map(([a]) => a)).size,
    );
}
const g = graph("static");
const groups = scc(g);
for (const a of [rs, cs, ms, cp, runner, task, rec, sc, status, sm, store])
    console.log(
        a,
        [...g.get(a)].filter((x) => groups.some((c) => c.includes(a) && c.includes(x))).map((x) => path.basename(x)),
    );
console.log(
    "dynamic",
    edges.filter(([a, , k]) => a === sm && k === "dynamic"),
);
const v = graph("value");
for (const f of [
    sm,
    t + "serverAuth.ts",
    t + "resourceClient.ts",
    t + "readDeadline.ts",
    c + "network/preference.ts",
    store,
]) {
    console.log(f, "to alert", route(v, f, alert), "to SM", route(v, f, sm));
}
console.log(
    "type SCC",
    scc(graph("all"))
        .filter((c) => c.includes("shared/database.ts") || c.includes(s + "retrieve.ts") || c.includes(s + "edits.ts"))
        .map((c) => [
            c.length,
            c.filter((f) => f.startsWith("shared/") || f.endsWith("retrieve.ts") || f.endsWith("edits.ts")),
        ]),
);
const page = s + "dynamicItems.ts",
    retrieve = s + "retrieve.ts";
check("type changes", [[page, retrieve], ...add(page, s + "lanes.ts")], [[page, retrieve]], "all");
check("asset", move(r + "storage.ts", d + "storageKey.ts", d + "chatHistoryStore.ts"), [
    [d + "chatHistoryStore.ts", r + "storage.ts"],
]);
const bySource = edges.filter(([a, b, k]) => production.has(a) && b === sm && k === "dynamic").map(([a]) => a);
console.log("dynamic inbound", bySource);
const core = scc(v)[0];
console.log(
    "outbound",
    [sm, t + "serverAuth.ts", t + "resourceClient.ts", t + "readDeadline.ts", c + "network/preference.ts"].map((f) => [
        f,
        [...v.get(f)].filter((x) => core.includes(x)),
    ]),
);
const sourceHash = d + "memory/sourceHash.ts";
const sources = [
    ...move(ms, sourceHash, routeSM, ...["analysis", "reconcile", "writer"].map((n) => s + n + ".ts")),
    ...add(ms, sourceHash),
    ...add(s + "window.ts", sourceHash),
    ...add(d + "chatHistoryCapture.ts", sourceHash),
    ...add(sourceHash, "shared/structuredMemory.ts"),
];
check("sourceHash", sources, [
    [s + "window.ts", ms],
    [s + "writer.ts", ms],
    [routeSM, ms],
]);
check("sourceHash+greeting", [...sources, [s + "window.ts", ms]], [[s + "window.ts", ms]]);
check("warning+serverAuth", [...warning, [t + "serverAuth.ts", alert]], [[sm, alert]], "value");
const labelsBackedge = [...notices, ...add(labels, store)];
check("labels-backedge", labelsBackedge, [[labels, store]]);
check("host+facade", [...limits, ...jobs, ...add(rec, runner)], [[rec, runner]]);
check("data+facade", [...data, ...add(cs, rs)], [[cs, rs]]);
check("failure+class", [...fail, ...add(failure, gen)], [[llm, gen]]);
check("snapshot-four", [...data, ...add(pr, d + "storeSnapshot.ts"), ...add(d + "storeSnapshot.ts", cs)], [[cs, pr]]);
check(
    "snapshot-only",
    [...data, ...add(pr, d + "storeSnapshot.ts"), ...add(d + "storeSnapshot.ts", cs, ms)],
    [[cs, pr]],
);
// A hypothetical snapshot module importing all three stores.
check(
    "data-backedge",
    [...data, ...add(pr, d + "storeSnapshot.ts"), ...add(d + "storeSnapshot.ts", cs, ms, cp)],
    [[cs, pr]],
);
console.log(
    "edits SCC",
    edges.filter(
        ([a, b]) =>
            ["edits", "facts", "pages"].map((x) => s + x + ".ts").includes(a) &&
            ["edits", "facts", "pages"].map((x) => s + x + ".ts").includes(b),
    ),
);

const afterHost = scc(graph("static", jobs)).find((c) => c.includes(task));
console.log("host residual", afterHost);
const shared = scc(graph("all")).find((c) => c.includes("shared/database.ts"));
console.log("shared internal edge kinds", [
    ...new Set(edges.filter(([a, b]) => shared.includes(a) && shared.includes(b)).map(([, , k]) => k)),
]);

console.log(
    "shared four",
    edges.filter(([a, b]) =>
        [a, b].every((f) =>
            ["shared/database.ts", "shared/jobs.ts", "shared/contextReport.ts", "shared/structuredMemory.ts"].includes(
                f,
            ),
        ),
    ),
);
console.log(
    "host links",
    edges.filter(([a, b, k]) => production.has(a) && b === runner && k === "static"),
);

const staticWave = graph(
    "static",
    wave.filter(([a]) => a !== sm),
);
const valueWave = graph("value", wave);
for (const [name, original, changed] of [
    ["static", g, staticWave],
    ["value", v, valueWave],
]) {
    const before = scc(original);
    const after = scc(changed);
    console.log(
        name,
        "new cyclic nodes",
        after.flat().filter((f) => !before.flat().includes(f)),
    );
    console.log(
        name,
        "remaining original groups",
        before.map((c) => [
            c[0],
            after.filter((group) => group.some((f) => c.includes(f))).map((group) => group.length),
        ]),
    );
}
