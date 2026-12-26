import ts from "typescript";
import path from "node:path";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";

const measure =
    process.argv.includes("--measure") ||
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
            spec = n.argument.literal;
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
    return out.sort((a, b) => b.length - a.length);
}
function route(g, a, b) {
    const q = [[a]],
        seen = new Set([a]);
    for (const p of q)
        for (const next of g.get(p.at(-1))) {
            if (next === b) return [...p, next].join(" → ");
            if (!seen.has(next)) {
                seen.add(next);
                q.push([...p, next]);
            }
        }
    return "none";
}
// Measure the actual tree, including new modules before staging. No simulated edges.
if (measure) {
    if (parseErrors.length) throw Error(parseErrors.join(", "));
    const g = graph("static");
    const sizes = (mode) => scc(graph(mode)).map((group) => group.length);
    const reachable = (start) => {
        const seen = new Set([start]);
        for (const file of seen) for (const next of g.get(file)) seen.add(next);
        return seen.size;
    };
    console.log(
        "Production modules",
        g.size,
        "static groups",
        sizes("static").join(","),
        "with dynamic",
        sizes("value").join(","),
    );
    const prefix = "server/src/prompt/";
    const memory = prefix + "memory/";
    const storage = "src/ts/storage/";
    for (const file of [
        memory + "memoryTasks.ts",
        memory + "limits.ts",
        "src/ts/parser/parser.svelte.ts",
        "src/ts/hash.ts",
        storage + "journalRecovery.ts",
        storage + "resourceSync.svelte.ts",
        storage + "recoveryDecisions.ts",
        storage + "sameJson.ts",
    ]) {
        if (!g.has(file)) continue;
        const source = readFileSync(file);
        const incoming = [...g.values()].filter((set) => set.has(file)).length;
        console.log(
            file,
            "lines",
            source.toString().split("\n").length - 1,
            "bytes",
            source.length,
            "in",
            incoming,
            "out",
            g.get(file).size,
            "reachable including self",
            reachable(file),
        );
    }
    for (const file of [prefix + "assemble.ts", memory + "structured/recordJob.ts", memory + "structured/rebuild.ts"])
        console.log(file, "to task service", route(g, file, memory + "memoryTasks.ts"));
    for (const file of ["src/ts/characterCards.ts", "src/ts/globalApi.svelte.ts"])
        console.log(route(g, file, "src/ts/parser/parser.svelte.ts"));
    for (const group of scc(g)) if (group.some((f) => f.startsWith(prefix))) console.log("Prompt cycle", group);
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
