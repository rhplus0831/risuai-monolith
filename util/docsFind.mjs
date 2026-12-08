// `pnpm docs:find [--guide <name>] [--] <term>...`: finds sections containing every literal term in their own
// text, including the heading. Case, backticks, and whitespace wrapping are ignored. An area name scopes the
// search to its guide tree. Exact and partial heading matches rank first, then total hits. Results show a snippet
// and the command to read the section.
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GUIDE_DIR, INDEX_DOC, parseGuide } from "./docsBudget.mjs";
import { guideNames, resolveGuide } from "./docsRead.mjs";

/** The most matching sections printed by one search. */
export const MAX_RESULTS = 20;

const USAGE = "usage: pnpm docs:find [--guide <name> | --guide=<name>] [--] <term>...\n";
const normalize = (text) => text.replace(/`/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const isDirectory = (root, rel) => statSync(path.join(root, rel), { throwIfNoEntry: false })?.isDirectory();

/** Repository-relative Markdown files under a guide directory, recursively. */
function markdownFiles(root, dir) {
    return readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
        .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
        .sort();
}

/** Files to search for a guide or an area inside the guide tree, the full tree without a name, or null for an unknown name. */
export function findGuides(root, guide) {
    if (guide == null) {
        const index = statSync(path.join(root, INDEX_DOC), { throwIfNoEntry: false })?.isFile() ? [INDEX_DOC] : [];
        return isDirectory(root, GUIDE_DIR) ? [...index, ...markdownFiles(root, GUIDE_DIR)] : index;
    }
    const name = guide.replace(/\/$/, "");
    const dir = path.join(GUIDE_DIR, name);
    const isAreaName = name.length > 0 && !path.isAbsolute(guide) && !/(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(name);
    if (isAreaName && isDirectory(root, dir)) {
        const tree = realpathSync(path.join(root, GUIDE_DIR));
        const area = realpathSync(path.join(root, dir));
        if (area.startsWith(tree + path.sep)) return markdownFiles(root, dir);
    }
    const rel = resolveGuide(root, name);
    if (!rel) return null;
    const file = path.relative(root, path.join(root, rel)).split(path.sep).join("/");
    // Only explicit file paths may name a file outside the guide tree and its index.
    if (rel !== name && file !== INDEX_DOC && !file.startsWith(GUIDE_DIR + "/")) return null;
    return [file];
}

/** Parses search terms and options, keeping the first scope for transcript counts even when the CLI rejects the call. */
export function parseFindArgs(args) {
    const terms = [];
    let scoped = false;
    let guide = null;
    let valid = true;
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === "--") {
            terms.push(...args.slice(i + 1));
            break;
        }
        if (arg === "--guide" || arg.startsWith("--guide=")) {
            let value = arg.slice("--guide=".length);
            if (arg === "--guide" && args[i + 1] !== undefined && !args[i + 1].startsWith("-")) {
                value = args[++i];
            }
            if (scoped || !value) valid = false;
            if (!scoped) guide = value || null;
            scoped = true;
        } else if (arg.startsWith("-")) {
            valid = false;
        } else {
            terms.push(arg);
        }
    }
    return { scoped, guide, terms, valid: valid && terms.length > 0 && terms.every(normalize) };
}

/** The reader name corresponding to a guide path. Explicit paths outside the guide tree keep their path. */
function nameOfFile(rel) {
    if (rel === INDEX_DOC) return "STRUCTURE";
    if (!rel.startsWith(GUIDE_DIR + "/")) return rel;
    return rel
        .slice(GUIDE_DIR.length + 1)
        .replace(/\.md$/, "")
        .replace(/\/README$/, "");
}

/** Counts non-overlapping occurrences of a non-empty literal term. */
function occurrences(text, term) {
    let count = 0;
    for (let index = text.indexOf(term); index !== -1; index = text.indexOf(term, index + term.length)) count++;
    return count;
}

/** The first matching body line, falling back to the first non-empty line or the heading, shortened for display. */
function sectionSnippet(lines, heading, terms) {
    const body = lines.slice(1);
    const line =
        body.find((raw) => {
            const normalized = normalize(raw);
            return terms.some((term) => normalized.includes(term));
        }) ??
        body.find((raw) => raw.trim()) ??
        heading;
    const snippet = line
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^(?:> *|(?:[-*+]|\d+\.)(?: |$))+/, "");
    return snippet.length > 140 ? snippet.slice(0, 137).trimEnd() + "..." : snippet;
}

/** All sections containing every term, sorted by heading match, hits, guide name, and heading position. */
export function searchFiles(root, rels, terms) {
    const wanted = terms.map(normalize);
    if (wanted.length === 0 || wanted.includes("")) return [];
    const query = wanted.join(" ");
    const matches = [];
    for (const rel of rels) {
        const guide = nameOfFile(rel);
        const text = readFileSync(path.join(root, rel), "utf8");
        const { sections } = parseGuide(text);
        const lines = text.split("\n");
        for (const [index, section] of sections.entries()) {
            const next = sections[index + 1];
            const own = lines.slice(section.line - 1, next ? next.line - 1 : lines.length);
            const normalized = normalize(own.join("\n"));
            const counts = wanted.map((term) => occurrences(normalized, term));
            if (counts.includes(0)) continue;
            const hits = counts.reduce((sum, count) => sum + count, 0);
            const heading = normalize(section.heading);
            const headingMatch = heading === query ? 2 : Number(wanted.some((term) => heading.includes(term)));
            matches.push({
                guide,
                rel,
                section,
                headingMatch,
                hits,
                snippet: sectionSnippet(own, section.heading, wanted),
            });
        }
    }
    return matches.sort((a, b) => {
        if (a.headingMatch !== b.headingMatch) return b.headingMatch - a.headingMatch;
        if (a.hits !== b.hits) return b.hits - a.hits;
        if (a.guide === b.guide) return a.section.line - b.section.line;
        if (a.guide === "STRUCTURE" || b.guide === "STRUCTURE") return a.guide === "STRUCTURE" ? -1 : 1;
        return a.guide < b.guide ? -1 : 1;
    });
}

/** A shell word that preserves the literal query or guide name when pasted into a command. */
function shellArgument(word) {
    if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(word)) return word;
    if (!/["$\\!`]/.test(word)) return `"${word}"`;
    return `'${word.replace(/'/g, "'\\''")}'`;
}

/** The search output, with at most MAX_RESULTS snippets and reader commands and a count when results are omitted. */
export function formatFindResults(matches, searchedCount) {
    if (matches.length === 0) {
        return `No section matched in ${searchedCount} guide ${searchedCount === 1 ? "file" : "files"}.\n`;
    }
    const blocks = matches.slice(0, MAX_RESULTS).map(({ guide, section, hits, snippet }) => {
        const query = shellArgument(section.heading.replace(/`/g, ""));
        return (
            `${guide} › ${section.heading}  (${hits} ${hits === 1 ? "hit" : "hits"}, ${section.ownBytes} bytes)\n` +
            `  "${snippet}"\n  pnpm docs:read ${shellArgument(guide)} ${query}`
        );
    });
    if (matches.length > MAX_RESULTS) {
        blocks.push(
            `${matches.length} sections matched. Showing ${MAX_RESULTS}. Add another term or use --guide <name>.`,
        );
    }
    return `${blocks.join("\n\n")}\n`;
}

/** The search command's stdout, stderr, and exit code, including usage and unknown-guide errors. */
export function findCommand(root, args) {
    const { guide, terms, valid } = parseFindArgs(args);
    if (!valid) return { out: "", err: USAGE, code: 2 };
    const rels = findGuides(root, guide);
    if (rels === null) {
        const names = isDirectory(root, GUIDE_DIR) ? guideNames(root) : [];
        return { out: "", err: `no guide named ${guide}; one of:\n${names.join("\n")}\n`, code: 2 };
    }
    const matches = searchFiles(root, rels, terms);
    return { out: formatFindResults(matches, rels.length), err: "", code: matches.length > 0 ? 0 : 1 };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
    process.stdout.on("error", (error) => {
        if (error.code !== "EPIPE") throw error;
    });
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const { out, err, code } = findCommand(root, process.argv.slice(2));
    process.stdout.write(out);
    process.stderr.write(err);
    process.exitCode = code;
}
