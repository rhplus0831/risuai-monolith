// Reads a recorded request the way the format sheet describes it: the dynamic section as a base plus numbered
// updates, resolved by displayed name; which item versions a request holds; and the section's own figures with a
// counter of one token per character. It knows nothing of what a request should hold.
//
// Values are imported from nowhere: the sentences below are copied from the format sheet.

import type { Entry, ItemId, ItemVersion, RequestRecord } from "./types.ts";

export const GUIDANCE_SENTENCE =
    "Updates to the entries above follow, oldest first, each naming an entry by its [name]. When an entry is named more than once, its latest explicit update replaces every earlier version, and an entry marked removed no longer applies.";
export const PRECEDENCE_SENTENCE =
    "These records are authoritative for the past, and the scene for the present; recent messages win over both.";

/** What the driver adds to the user message of the `send` action at this index, so that a message can be told apart. */
export const messageTag = (action: number) => `(step ${action + 1})`;
/** The tag of the message of the send `send` once the action `action` rewrote it. It holds no other message's tag. */
export const editedTag = (send: number, action: number) => `(step ${send + 1}, rewritten in step ${action + 1})`;
/** The same for the question of the `ooc` action at this index. */
export const questionTag = (action: number) => `(question ${action + 1})`;
export const CURRENT_POINT = "Current point:";

/**
 * An item version with what identifies it in a text. Most versions have one marker; a rendering that reads a chat
 * variable, holds an injected text or names another page is told apart only by several strings together.
 */
export type ModelVersion = ItemVersion & {
    needles: string[];
    /**
     * A page's title, not an item's text. `names`: any one of the needles, looked for in the section's `[name]`
     * lines. `anywhere`: looked for in the whole request.
     */
    title?: "names" | "anywhere";
};

/** Every version of every item, by item. */
export type Registry = ReadonlyMap<ItemId, readonly ModelVersion[]>;

export type Block = {
    name: string;
    /** Null for `Removed: [name]`. */
    body: string | null;
    owner: "lore" | "memory";
};

export type ParsedSection = {
    /** The section's entries as recorded, for byte comparison. */
    entries: Entry[];
    base: Block[];
    updates: { number: number; blocks: Block[]; entry: number }[];
    /** Whatever the format sheet does not allow. */
    problems: string[];
};

const NAME = /^(Updated: |Removed: )?\[(.+)\]$/;
const LORE_NAME = /^Lore(?: \(\d+\))?$/;
const UPDATE_OPEN = /^<Update (\d+)>$/;
const HEADINGS = new Set([
    "Ongoing details:",
    "Current facts:",
    "<Active Lorebook Entries>",
    "</Active Lorebook Entries>",
]);

export function sectionEntries(record: RequestRecord): Entry[] {
    return record.section ? record.entries.slice(record.section.from, record.section.to) : [];
}

export function parseSection(entries: Entry[]): ParsedSection {
    const parsed: ParsedSection = { entries, base: [], updates: [], problems: [] };
    let guidance = 0;
    entries.forEach((entry, index) => {
        let update: ParsedSection["updates"][number] | null = null;
        let block: { target: Block; lines: string[] } | null = null;
        const close = () => {
            if (block && block.target.body !== null) block.target.body = block.lines.join("\n").trim();
            block = null;
        };
        for (const line of entry.text.split("\n")) {
            const opened = UPDATE_OPEN.exec(line);
            if (opened) {
                close();
                update = { number: Number(opened[1]), blocks: [], entry: index };
                if (update.number !== parsed.updates.length + 1) {
                    parsed.problems.push(`update ${update.number} stands at place ${parsed.updates.length + 1}`);
                }
                parsed.updates.push(update);
                continue;
            }
            if (update && line === `</Update ${update.number}>`) {
                close();
                update = null;
                continue;
            }
            if (line === GUIDANCE_SENTENCE) {
                close();
                guidance += 1;
                if (parsed.updates.length > 0) parsed.problems.push("the guidance sentence stands after an update");
                continue;
            }
            if (line === PRECEDENCE_SENTENCE) {
                // At the top of the first memory entry of a base, or in front of the first update that holds memory.
                const later = [...parsed.base, ...parsed.updates.flatMap(({ blocks }) => blocks)];
                if (block || update || later.some(({ owner }) => owner === "memory")) {
                    parsed.problems.push("the precedence sentence stands behind what it introduces");
                }
                close();
                continue;
            }
            if (!update && HEADINGS.has(line)) {
                close();
                continue;
            }
            const named = NAME.exec(line);
            // A base names an entry bare, an update says what happens to it.
            if (named && Boolean(named[1]) === Boolean(update)) {
                close();
                const target: Block = {
                    name: named[2],
                    body: named[1] === "Removed: " ? null : "",
                    owner: LORE_NAME.test(named[2]) ? "lore" : "memory",
                };
                if (update) update.blocks.push(target);
                else {
                    if (parsed.updates.length > 0) parsed.problems.push(`[${target.name}] stands bare after an update`);
                    parsed.base.push(target);
                }
                block = { target, lines: [] };
                continue;
            }
            if (block && (block as { target: Block }).target.body !== null) {
                (block as { lines: string[] }).lines.push(line);
            } else if (line.trim() !== "") parsed.problems.push(`a line outside every entry: ${line}`);
        }
        close();
        if (update) parsed.problems.push(`update ${(update as { number: number }).number} is not closed`);
    });
    if (guidance !== (parsed.updates.length > 0 ? 1 : 0)) {
        parsed.problems.push(`the guidance sentence stands ${guidance} times with ${parsed.updates.length} updates`);
    }
    const known = new Set(parsed.base.map((block) => block.name));
    for (const update of parsed.updates) {
        for (const block of update.blocks) {
            if (block.body === null && !known.has(block.name)) {
                parsed.problems.push(`[${block.name}] is removed but was never sent`);
            }
            known.add(block.name);
        }
    }
    return parsed;
}

/** What the guidance sentence tells the model to read as current. */
export function resolveSection(parsed: ParsedSection): Map<string, string> {
    const current = new Map<string, string>();
    for (const block of [...parsed.base, ...parsed.updates.flatMap((update) => update.blocks)]) {
        if (block.body === null) current.delete(block.name);
        else current.set(block.name, block.body);
    }
    return current;
}

/** Whether `current` is `previous` byte for byte, with or without more entries after it. */
export function extendsSection(previous: Entry[], current: Entry[]): boolean {
    return (
        previous.length <= current.length &&
        previous.every((entry, index) => entry.role === current[index].role && entry.text === current[index].text)
    );
}

/** Whether `current` is `previous` with nothing but more updates after it. A new base can begin with the old one. */
export function continuesSection(previous: ParsedSection, current: ParsedSection): boolean {
    const { entries, updates } = current;
    return (
        extendsSection(previous.entries, entries) &&
        entries.length - previous.entries.length ===
            updates.filter(({ entry }) => entry >= previous.entries.length).length
    );
}

export type SectionFigures = {
    patches: number;
    itemChanges: number;
    baseTokens: number;
    patchTokens: number;
    staleTokens: number;
    /** The same when a text that came back is counted once for both copies. */
    staleDistinctTokens: number;
    loreTokens: number;
    /** The items that changed `itemChanges` times. */
    changedMost: ItemPlace[];
    /** For each owner's items in order of appearance, the block that brought them: 0 is the base. */
    broughtBy: Record<ItemPlace["owner"], number[]>;
};
/** An item by its owner and its place among that owner's items, in order of first appearance. */
type ItemPlace = { owner: "lore" | "memory"; item: number };

/** The section's figures counted by hand from its text: one character is one token. */
export function measureSection(parsed: ParsedSection): SectionFigures {
    const updateEntries = new Set(parsed.updates.map((update) => update.entry));
    const figures: SectionFigures = {
        patches: parsed.updates.length,
        itemChanges: 0,
        baseTokens: 0,
        patchTokens: 0,
        staleTokens: 0,
        staleDistinctTokens: 0,
        loreTokens: 0,
        changedMost: [],
        broughtBy: { lore: [], memory: [] },
    };
    parsed.entries.forEach((entry, index) => {
        if (updateEntries.has(index)) figures.patchTokens += entry.text.length;
        else {
            figures.baseTokens += entry.text.length;
            if (entry.text.startsWith("<Active Lorebook Entries>")) figures.loreTokens += entry.text.length;
        }
    });
    for (const update of parsed.updates) {
        const lore = update.blocks.filter((block) => block.owner === "lore");
        if (lore.length === 0) continue;
        const whole = parsed.entries[update.entry].text.length;
        const own = lore
            .map((block) =>
                block.body === null ? `Removed: [${block.name}]` : `Updated: [${block.name}]\n${block.body}`,
            )
            .join("\n\n").length;
        figures.loreTokens += lore.length === update.blocks.length ? whole : Math.min(whole, own);
    }
    const shown = new Map<string, string>();
    const changes = new Map<string, number>();
    const brought = new Map<string, number>();
    const stale = new Map<string, Set<string>>();
    for (const block of parsed.base) {
        shown.set(block.name, block.body ?? "");
        changes.set(block.name, 0);
        brought.set(block.name, 0);
    }
    parsed.updates.forEach(({ blocks }, index) => {
        for (const { name } of blocks) if (!brought.has(name)) brought.set(name, index + 1);
    });
    for (const block of parsed.updates.flatMap((update) => update.blocks)) {
        changes.set(block.name, changes.has(block.name) ? changes.get(block.name)! + 1 : 0);
        const old = shown.get(block.name);
        if (old !== undefined) {
            figures.staleTokens += old.length;
            stale.set(block.name, (stale.get(block.name) ?? new Set()).add(old));
        }
        if (block.body === null) shown.delete(block.name);
        else shown.set(block.name, block.body);
    }
    figures.itemChanges = Math.max(0, ...changes.values());
    for (const [name, times] of changes) {
        const owner = LORE_NAME.test(name) ? "lore" : "memory";
        figures.broughtBy[owner].push(brought.get(name)!);
        const item = figures.broughtBy[owner].length;
        if (times === figures.itemChanges && times > 0) figures.changedMost.push({ owner, item });
    }
    for (const texts of stale.values()) for (const text of texts) figures.staleDistinctTokens += text.length;
    return figures;
}

// ---------------------------------------------------------------------------------------------------------------
// Which versions a request holds

/** Pieces of a request small enough that two versions of one item do not stand in the same one. */
export type Pieces = { all: string[]; front: string[]; section: string[]; chat: string[]; names: string[] };

/** Cuts a text at every `[name]` line and tag line; the name lines themselves are left out. */
function pieces(text: string): string[] {
    const out: string[] = [];
    let lines: string[] = [];
    for (const line of text.split("\n")) {
        if (NAME.test(line) || UPDATE_OPEN.test(line) || HEADINGS.has(line)) {
            out.push(lines.join("\n"));
            lines = [];
        } else lines.push(line);
    }
    out.push(lines.join("\n"));
    return out.filter((piece) => piece.trim() !== "");
}

function strings(value: unknown, out: string[] = []): string[] {
    if (typeof value === "string") out.push(value);
    else if (Array.isArray(value)) for (const item of value) strings(item, out);
    else if (value && typeof value === "object") for (const item of Object.values(value)) strings(item, out);
    return out;
}

export function requestPieces(record: RequestRecord): Pieces {
    const front = record.section ? record.entries.slice(0, record.section.from) : record.entries;
    const section = sectionEntries(record);
    return {
        all: [
            ...record.entries.flatMap((entry) => pieces(entry.text)),
            ...strings(record.body).flatMap(pieces),
            record.url,
            ...Object.values(record.headers),
        ],
        front: front.flatMap((entry) => pieces(entry.text)),
        section: section.flatMap((entry) => pieces(entry.text)),
        // Without a section nothing tells where the front ends, so an entry counts for both places.
        chat: (record.section ? record.entries.slice(record.section.to) : record.entries).flatMap((entry) =>
            pieces(entry.text),
        ),
        names: section.flatMap((entry) => entry.text.split("\n").filter((line) => NAME.test(line))),
    };
}

const holdsAll = (text: string, needles: readonly string[]) => needles.every((needle) => text.includes(needle));

/** Whether `text` is this version, not a sibling that has everything this one has and more. */
function isVersion(text: string, version: ModelVersion, siblings: readonly ModelVersion[]): boolean {
    return (
        holdsAll(text, version.needles) &&
        !siblings.some(
            (other) =>
                other.needles.length > version.needles.length &&
                version.needles.every((needle) => other.needles.includes(needle)) &&
                holdsAll(text, other.needles),
        )
    );
}

export function holdsVersion(
    found: Pieces,
    version: ModelVersion,
    registry: Registry,
    place?: "section" | "front" | "chat",
): boolean {
    const siblings = registry.get(version.item) ?? [];
    if (version.title === "names") {
        return found.names.some((name) => version.needles.some((needle) => name.includes(needle)));
    }
    const texts = found[place ?? "all"];
    return texts.some((text) => isVersion(text, version, siblings));
}

/** The item version a block's text is. An entry that holds another's injected text is the one with more needles. */
export function versionOf(body: string, registry: Registry): ModelVersion | undefined {
    let best: ModelVersion | undefined;
    for (const versions of registry.values()) {
        for (const version of versions) {
            if (version.title || !isVersion(body, version, versions)) continue;
            if (!best || version.needles.length > best.needles.length) best = version;
        }
    }
    return best;
}

export type Reading = { name: string; body: string; version: ModelVersion };

/** The resolved section by item: every current `[name]` whose text is a known version. */
export function readItems(parsed: ParsedSection, registry: Registry): Map<ItemId, Reading[]> {
    const out = new Map<ItemId, Reading[]>();
    for (const [name, body] of resolveSection(parsed)) {
        const version = versionOf(body, registry);
        if (version) out.set(version.item, [...(out.get(version.item) ?? []), { name, body, version }]);
    }
    return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Cache markers and cache warm requests

const blocksOf = (content: unknown): Record<string, unknown>[] =>
    (Array.isArray(content) ? content : []).filter((block) => typeof block === "object" && block !== null);

/** Whether a Claude request carries a cache marker at all. */
export const isMarked = ({ body }: RequestRecord) => JSON.stringify(body ?? null).includes('"cache_control"');

/** Whether the newest tool result of a Claude request carries a cache marker; null where it has no tool result. */
export function marksToolResult({ body }: RequestRecord): boolean | null {
    const { messages } = body as { messages?: { content?: unknown }[] };
    const results = (messages ?? [])
        .flatMap(({ content }) => blocksOf(content))
        .filter(({ type }) => type === "tool_result");
    return results.length > 0 ? "cache_control" in results.at(-1)! : null;
}

/** What a warm request may end with in place of the messages it cut away. It carries no item. */
const WARM_CLOSING = "Continue.";

/** A warm request's entries without that closing message. */
export function warmedEntries({ entries }: RequestRecord): Entry[] {
    const last = entries.at(-1);
    return last?.role === "user" && last.text === WARM_CLOSING ? entries.slice(0, -1) : entries;
}

/** The number of entries up to and including the last one with a cache marker, or null where none has one. */
export function markedEntries({ body, entries }: RequestRecord): number | null {
    const { system, messages } = body as { system?: unknown; messages?: { content?: unknown }[] };
    const blocks = [system, ...(messages ?? []).map(({ content }) => content)].flatMap((content): unknown[] =>
        Array.isArray(content) ? content : content ? [content] : [],
    );
    if (blocks.length !== entries.length) return null;
    const last = blocks.findLastIndex(
        (block) => typeof block === "object" && block !== null && "cache_control" in block,
    );
    return last < 0 ? null : last + 1;
}
