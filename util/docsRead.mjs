// `pnpm docs:read <guide> [heading...]`: the guide reader of the Agent Read Protocol. With a guide alone it prints the
// headings with their bytes and adds a whole-guide hint for `STRUCTURE.md` and small guides. With a heading it prints that section
// through its subsections. The guide is a name (`chat-store`, `structured-memory/read`), an area folder
// (`structured-memory`, its `README.md`), `STRUCTURE`, or a path. `README` and `README.md` (also with `./`) name Doc
// Maintenance. Headings and queries ignore backticks and case, matching whole text, then prefix, then substring;
// several matches list themselves instead of printing one.
// The heading arguments joined by spaces are one query, so a heading of several words needs no quotes. When that
// matches no heading and there are several arguments, each argument is a heading of its own (quote one of several
// words): the sections found print in document order, and an argument naming no single heading gets a warning on
// stderr, before the sections, with exit code 2.
// `pnpm docs:read <guide> --all` prints the whole guide. `pnpm docs:read <guide>:<heading> [<guide>:<heading>...]`
// reads each token as its own section query, prints sections in argument order, and warns separately about misses.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GUIDE_DIR, INDEX_DOC, parseGuide } from "./docsBudget.mjs";

/** The largest guide whose outline includes the whole-guide hint. */
export const SMALL_GUIDE_BYTES = 20_000;

/** The repository path `name` names, or null: README aliases name Doc Maintenance; otherwise paths come first. */
export function resolveGuide(root, name) {
    if (/^(?:\.\/)?README(?:\.md)?$/.test(name)) name = `${GUIDE_DIR}/README.md`;
    const stripped = name.replace(/\.md$/, "").replace(/\/$/, "");
    const candidates = [
        name,
        `${GUIDE_DIR}/${stripped}.md`,
        `${GUIDE_DIR}/${stripped}/README.md`,
        ...(stripped === "STRUCTURE" ? [INDEX_DOC] : []),
    ];
    return (
        candidates.find((rel) => {
            const file = path.join(root, rel);
            return existsSync(file) && statSync(file).isFile();
        }) ?? null
    );
}

/** The guide names `resolveGuide` accepts under `root`, sorted: a folder guide as `area/guide`, a folder as `area`. */
export function guideNames(root) {
    return readdirSync(path.join(root, GUIDE_DIR), { recursive: true })
        .filter((rel) => rel.endsWith(".md"))
        .map((rel) =>
            rel
                .split(path.sep)
                .join("/")
                .replace(/\.md$/, "")
                .replace(/\/README$/, ""),
        )
        .sort();
}

/** One line per heading of `text`: the heading as written, then its own bytes and, with subsections, its total. */
export function outline(text) {
    return parseGuide(text).sections.map(({ level, heading, bytes, ownBytes }) => {
        const size = bytes === ownBytes ? `${ownBytes} bytes` : `${ownBytes} bytes, ${bytes} with subsections`;
        return `${"#".repeat(level)} ${heading}  (${size})`;
    });
}

const plain = (heading) => heading.replace(/`/g, "").toLowerCase();
const headingLine = (section) => `${"#".repeat(section.level)} ${section.heading}`;

/** The headings among `sections` that `query` names: by whole text, else by prefix, else by substring. */
function headingMatches(sections, query) {
    const wanted = plain(query.trim());
    return (
        [
            sections.filter((section) => plain(section.heading) === wanted),
            sections.filter((section) => plain(section.heading).startsWith(wanted)),
            sections.filter((section) => plain(section.heading).includes(wanted)),
        ].find((found) => found.length > 0) ?? []
    );
}

/** Why `query` names no single heading: `matches` when it names several, else every heading of `sections`. */
function missMessage(query, matches, sections) {
    const names = (matches.length > 0 ? matches : sections).map((section) => `  ${headingLine(section)}`).join("\n");
    const problem = matches.length > 0 ? `matches ${matches.length} headings` : "matches no heading";
    return `"${query}" ${problem}:\n${names}`;
}

/** The text of `section`, one of `sections` of `text`, running to the next heading of the same or a higher level. */
function sectionBody(text, sections, section) {
    const next = sections.slice(sections.indexOf(section) + 1).find((other) => other.level <= section.level);
    const lines = text.split("\n");
    return lines
        .slice(section.line - 1, next ? next.line - 1 : lines.length)
        .join("\n")
        .trimEnd();
}

/**
 * The section of `text` that `query` names: `{ section, text }`, the text running to the next heading of the same
 * or a higher level. Throws, naming the candidates, when the query matches none or several headings.
 */
export function sectionText(text, query) {
    const { sections } = parseGuide(text);
    const matches = headingMatches(sections, query);
    if (matches.length !== 1) throw new Error(missMessage(query, matches, sections));
    return { section: matches[0], text: sectionBody(text, sections, matches[0]) };
}

/**
 * The sections of `text` that the heading arguments `queries` name: `{ found, missed }`. The arguments joined by
 * spaces are one query; when that matches no heading and there are several arguments, each argument is a query of
 * its own. `found` holds `{ query, section, text }` as `sectionText` gives them, in argument order; `missed` holds
 * `{ query, matches }`, `matches` the several headings the query names, or none.
 */
export function sectionTexts(text, queries) {
    const { sections } = parseGuide(text);
    const joined = queries.join(" ");
    const each = queries.length > 1 && headingMatches(sections, joined).length === 0 ? queries : [joined];
    const found = [];
    const missed = [];
    for (const query of each) {
        const matches = headingMatches(sections, query);
        if (matches.length === 1) {
            found.push({ query, section: matches[0], text: sectionBody(text, sections, matches[0]) });
        } else {
            missed.push({ query, matches });
        }
    }
    return { found, missed };
}

/**
 * What `docs:read <guide> <heading>...` prints for the guide at `rel` with text `text`: `{ out, err }`. `out` holds
 * each section `sectionTexts` found under a `<rel>:<line>` line, in document order, a section inside another printed
 * one left out. `err` is empty when every query named one heading; otherwise it names each query that did not, with
 * the candidates, and for several queries says how many sections are missing and that a query may be a typo.
 */
export function sectionReport(rel, text, queries) {
    const { found, missed } = sectionTexts(text, queries);
    const printed = [];
    for (const entry of found.toSorted((a, b) => a.section.line - b.section.line)) {
        const last = printed.at(-1);
        if (last && entry.section.line < last.section.line + last.text.split("\n").length) continue;
        printed.push(entry);
    }
    const out = printed.map((entry) => `${rel}:${entry.section.line}\n${entry.text}\n`).join("\n");
    if (missed.length === 0) return { out, err: "" };
    const { sections } = parseGuide(text);
    const total = found.length + missed.length;
    if (total === 1) return { out, err: `${missMessage(missed[0].query, missed[0].matches, sections)}\n` };
    const rest = found.length > 0 ? `the other ${found.length} follow` : "nothing is printed";
    const lines = [
        `warning: ${missed.length} of ${total} headings name no single section (a typo?); ${rest}.`,
        `Each argument was read as a heading of its own, since "${queries.join(" ")}" matches no heading.`,
    ];
    for (const { query, matches } of missed) {
        if (matches.length === 0) lines.push(`  "${query}" matches no heading`);
        else
            lines.push(
                `  "${query}" matches ${matches.length} headings:`,
                ...matches.map((s) => `    ${headingLine(s)}`),
            );
    }
    if (missed.some(({ matches }) => matches.length === 0)) {
        lines.push(`headings of ${rel}:`, ...sections.map((section) => `  ${headingLine(section)}`));
    }
    return { out, err: `${lines.join("\n")}\n` };
}

/** The guide and heading in a multi-guide token, split at its first colon, or null when either part is absent. */
export function splitMultiSpec(argument) {
    const colon = argument.indexOf(":");
    return colon > 0 && colon < argument.length - 1 ? [argument.slice(0, colon), argument.slice(colon + 1)] : null;
}

/** Parses each multi-guide token in order into its argument, resolved path, heading, and any problem. */
export function parseMultiSpecs(root, args) {
    return args.map((argument) => {
        const parts = splitMultiSpec(argument);
        if (!parts) return { argument, rel: null, heading: null, problem: "expected <guide>:<heading>" };
        const [name, heading] = parts;
        const rel = resolveGuide(root, name);
        if (!rel) return { argument, rel, heading, problem: `no guide named ${name}` };
        return { argument, rel, heading };
    });
}

/**
 * The sections selected by multi-guide tokens in argument order, with duplicate sections printed once
 * and one warning per token that fails to select a section.
 */
export function multiSectionReport(root, args) {
    const printed = new Set();
    const out = [];
    const err = [];
    for (const { argument, rel, heading, problem } of parseMultiSpecs(root, args)) {
        if (problem) {
            err.push(`warning: "${argument}": ${problem}\n`);
            continue;
        }
        const text = readFileSync(path.join(root, rel), "utf8");
        const { sections } = parseGuide(text);
        const matches = headingMatches(sections, heading);
        if (matches.length !== 1) {
            err.push(`warning: ${rel}: ${missMessage(heading, matches, sections)}\n`);
            continue;
        }
        const section = matches[0];
        const location = `${rel}:${section.line}`;
        if (printed.has(location)) continue;
        printed.add(location);
        out.push(`${location}\n${sectionBody(text, sections, section)}\n`);
    }
    return { out: out.join("\n"), err: err.join("") };
}

/** The reader's stdout, stderr, and exit code for a guide outline, section queries, or a whole-guide read. */
export function readCommand(root, args) {
    const all = args.includes("--all");
    const [name, ...rest] = all ? args.filter((argument) => argument !== "--all") : args;
    if (all && (args.length !== 2 || !name)) {
        return { out: "", err: "usage: pnpm docs:read <guide> --all\n", code: 2 };
    }
    if (!name) {
        return {
            out: "",
            err: `usage: pnpm docs:read <guide> [heading...]\nguides:\n${guideNames(root).join("\n")}\n`,
            code: 2,
        };
    }
    const rel = resolveGuide(root, name);
    if (!all && !rel && splitMultiSpec(name)) {
        const { out, err } = multiSectionReport(root, args);
        return { out, err, code: err ? 2 : 0 };
    }
    if (!rel) {
        return { out: "", err: `no guide named ${name}; one of:\n${guideNames(root).join("\n")}\n`, code: 2 };
    }
    const text = readFileSync(path.join(root, rel), "utf8");
    if (all) return { out: `${rel}:1\n${text}${text.endsWith("\n") ? "" : "\n"}`, err: "", code: 0 };
    if (rest.length === 0) {
        const bytes = Buffer.byteLength(text);
        let out = `${rel} (${bytes} bytes)\n${outline(text).join("\n")}\n`;
        if (rel === INDEX_DOC || bytes <= SMALL_GUIDE_BYTES) {
            const label = rel === INDEX_DOC ? "Index" : "Small guide (at most 20,000 bytes)";
            out += `${label}: pnpm docs:read ${name} --all prints it whole; use Read only where the reading rules allow it.\n`;
        }
        return { out, err: "", code: 0 };
    }
    const { out, err } = sectionReport(rel, text, rest);
    return { out, err, code: err ? 2 : 0 };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
    process.stdout.on("error", (error) => {
        if (error.code !== "EPIPE") throw error;
    });
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const { out, err, code } = readCommand(root, process.argv.slice(2));
    process.stderr.write(err);
    process.stdout.write(out);
    process.exitCode = code;
}
