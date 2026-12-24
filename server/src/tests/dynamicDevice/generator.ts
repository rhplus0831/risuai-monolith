// Seeded sequences for the dynamic section test device. One seed is one sequence: a start world and a plain list of
// actions over stable slots, so an action can be taken out without renaming what stays.
//
// `Tracker` follows which entries are live, off or deleted, which pages exist, what an entry reads and which
// requests were made. The generator offers only actions the tracker accepts, and shrinking replays what is left
// through it (`project`). It decides what is worth doing, never what a request should hold: that is the reference
// model's work.
import fc from "fast-check";
import type {
    Action,
    ActionType,
    ItemId,
    Layout,
    LoreSeed,
    LoreSlot,
    PageSeed,
    PageSlot,
    RecordSeed,
    ReplyScript,
    Sequence,
    World,
} from "./types.ts";

/** Raised with every change that gives a seed another sequence. */
export const GENERATOR_VERSION = 4;

export const FACTS_PER_PAGE = 8;
/** Records a chat may hold at once, so that required memory stays well under its cap of 1,500 characters. */
export const RECORDS_MAX = 14;
export const MARKER = /Mk[0-9a-z]{4}x/;

/** How often each action is drawn where it applies. Zero: never. */
export type ActionWeights = Record<Exclude<ActionType, "send">, number>;

/** What the driver has to support: the first tier of the build contract. */
export const TIER_1: Readonly<ActionWeights> = {
    reroll: 3,
    preview: 3,
    advance: 4,
    ooc: 3,
    loreEdit: 5,
    loreRename: 2,
    loreDelete: 4,
    loreOff: 4,
    loreOn: 16,
    loreActivation: 3,
    recordAdd: 4,
    recordEdit: 5,
    recordDelete: 4,
    factHide: 4,
    factShow: 24,
    pageMode: 5,
    pageRename: 2,
    pageTrash: 3,
    pageRestore: 20,
    memorySwitch: 2,
    setVar: 10,
    connection: 2,
    warming: 8,
    credential: 2,
    compact: 9,
    continue: 0,
    loreRecreate: 0,
    loreTwin: 0,
    moduleOff: 0,
    moduleOn: 0,
    moduleRemove: 0,
    versionSwitch: 0,
    chatTrash: 0,
    chatRestore: 0,
    characterTrash: 0,
    characterRestore: 0,
    restart: 0,
    seedEvent: 0,
    writerDrop: 0,
    dropUndo: 0,
    messageEdit: 0,
    messageDelete: 0,
};

/**
 * Weights for the second tier, to be switched on type by type once the driver supports it. `seedEvent` stays at
 * zero: events are outside the decidable vocabulary.
 */
export const TIER_2: Readonly<Partial<ActionWeights>> = {
    continue: 3,
    loreRecreate: 8,
    loreTwin: 4,
    moduleOff: 5,
    moduleOn: 9,
    moduleRemove: 2,
    versionSwitch: 4,
    chatTrash: 2,
    characterTrash: 2,
    restart: 2,
    writerDrop: 3,
    dropUndo: 14,
};

export type GeneratorOptions = {
    weights?: Partial<ActionWeights>;
    /** How often each reply is scripted. Only `ok` belongs to the first tier. */
    replies?: Partial<Record<ReplyScript, number>>;
    /** Share of the questions about a past span that are sent rather than previewed. */
    oocAnswers?: number;
};

/** A sequence that draws from both tiers (`DYNAMIC_TIER=2`). */
export const BOTH_TIERS: Readonly<GeneratorOptions> = {
    weights: TIER_2,
    replies: { ok: 6, unpunctuated: 1, rejected: 1, http500: 1, toolCall: 1 },
    oocAnswers: 0.5,
};

// ---------------------------------------------------------------------------------------------------------------
// Names and texts. Matching a keyword ignores case and spaces, so no keyword may arise from two joined words.

const KEYWORDS = ["zephyr", "quokka", "vortex", "jukebox"];
const FILLER = ["calm", "grey", "north", "small", "old", "plain", "wide", "soft"];
const TITLES =
    "Ingrid Tobias Noemi Caspar Linnea Edmund Rosalie Hector Matilda Osric Pernille Silas Beatrix Lorcan Helga Dorian".split(
        " ",
    );
const LABELS =
    "Pier Tower Boat Gate Mill Barn Well Oven Loft Yard Cave Dock Shed Pond Ford Moor Fens Glen Nook Apse Cove Dell".split(
        " ",
    );

const MINUTE = 60_000;
/** The virtual clock moves in these steps. */
export const CLOCK_STEP = 20_000;
/** Past the moment the first cache warm request leaves (280 s), with margin. */
export const WARM_WAIT = 5 * MINUTE + CLOCK_STEP;

/** Long enough for all five warm requests of one registration, and then some. */
export const LONG_WAIT = 30 * MINUTE;
/** What a slow reply takes: past the shortest assumed cache lifetime, which counts from the request's start. */
const SLOW_REPLY = 2 * MINUTE + CLOCK_STEP;

/** One drawn integer as a stream of numbers in [0, 1) (mulberry32). */
function spin(seed: number): () => number {
    let a = seed | 0;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
}
const pickOf = <T>(items: readonly T[], roll: number): T => items[Math.floor(roll * items.length)];

function weighted<T>(rows: readonly (readonly [T, number])[], roll: number): T | undefined {
    let left = roll * rows.reduce((sum, [, weight]) => sum + weight, 0);
    for (const [value, weight] of rows) {
        left -= weight;
        if (left < 0) return value;
    }
    return undefined;
}

/** Hands out markers, texts, titles and labels, each once per sequence. */
class Mint {
    #markers = 0;
    #titles = 0;
    #labels = 0;
    marker() {
        return `Mk${(++this.#markers).toString(36).padStart(4, "0")}x`;
    }
    text(reads?: string) {
        const marker = this.marker();
        const n = this.#markers;
        const words = `${FILLER[n % FILLER.length]} ${FILLER[(n * 3 + 1) % FILLER.length]}`;
        return { marker, text: reads ? `${marker} ${words} {{getvar::${reads}}}` : `${marker} ${words}` };
    }
    title() {
        return numbered(TITLES, this.#titles++);
    }
    label() {
        return numbered(LABELS, this.#labels++);
    }
}
const numbered = (pool: readonly string[], n: number) =>
    n < pool.length ? pool[n] : `${pool[n % pool.length]}${"abcdefgh"[Math.floor(n / pool.length) - 1]}`;

/** The chat variable a text reads, if any. */
export const readsOf = (text: string) => /\{\{getvar::(\w+)\}\}/.exec(text)?.[1];

// ---------------------------------------------------------------------------------------------------------------
// The state an action's precondition is checked against

type Version = "A" | "B";
type LoreState = {
    slot: LoreSlot;
    /** The world entry whose keyword activates it: itself, or the entry it was made like. */
    root: LoreSlot;
    id: string;
    /** Active by a keyword now. `keyed`: has one, though a person may have made it always active. */
    keyword: boolean;
    keyed: boolean;
    home: LoreSeed["home"];
    reads?: string;
    fleeting?: true;
    /** No send was made since it came to share an entry's id. */
    unsent?: boolean;
    /** The character versions that hold it. */
    in: Set<Version>;
    off: boolean;
    marker: string;
    /** Its text stands behind the chat, not in the section. */
    atDepth?: boolean;
};
type RecordState = RecordSeed & {
    page: PageSlot;
    hidden: boolean;
    deleted: boolean;
    /** The memory writer took it off its page. */
    dropped: boolean;
};
type PageState = { slot: PageSlot; kind: PageSeed["kind"]; mode: "always" | "never"; trashed: boolean };
/** What a connection's section roughly holds: enough to know whether a compaction can be asked for. */
type Section = { items: Map<string, string>; freeable: boolean };

const IN_FRONT: readonly RecordSeed["part"][] = ["identity", "note"];

export class Tracker {
    readonly world: World;
    readonly lore = new Map<LoreSlot, LoreState>();
    readonly pages = new Map<PageSlot, PageState>();
    readonly records = new Map<ItemId, RecordState>();
    readonly vars: Record<string, string>;
    version: Version = "A";
    module: "on" | "off" | "removed" = "on";
    chatTrashed = false;
    characterTrashed = false;
    connection: "A" | "B" = "A";
    warming: boolean;
    credential = true;
    memory = true;
    /** The indexes of the `send` actions so far. */
    readonly sends: number[] = [];
    readonly #sections: Record<"A" | "B", Section | null> = { A: null, B: null };
    #newest: readonly LoreSlot[] = [];
    #idle = 0;
    #loreTouched = false;
    #compaction: "now" | "expiry" | null = null;
    /** The connection of the last committed section: the one a compaction is about. */
    #committedOn: "A" | "B" = "A";
    #last: ActionType | null = null;
    #deleted: ItemId | undefined;
    #count = 0;

    constructor(world: World) {
        this.world = world;
        this.vars = { ...world.vars };
        this.warming = world.warming;
        for (const seed of world.lore) {
            const { slot, id, home, marker } = seed;
            const inB = world.versionB?.[slot] !== null;
            this.lore.set(slot, {
                slot,
                root: slot,
                id,
                keyword: seed.activation !== "always",
                keyed: seed.activation !== "always",
                home,
                reads: readsOf(seed.text),
                fleeting: seed.fleeting,
                in: new Set(inB ? ["A", "B"] : ["A"]),
                off: false,
                marker,
            });
        }
        for (const { slot, kind, records } of world.pages) {
            this.pages.set(slot, { slot, kind, mode: "always", trashed: false });
            for (const record of records) this.#addRecord(slot, record);
        }
    }

    // Reading the state

    live(slot: LoreSlot): LoreState | undefined {
        const entry = this.lore.get(slot);
        if (!entry?.in.has(this.version)) return undefined;
        return entry.home === "module" && this.module === "removed" ? undefined : entry;
    }
    /** Whether an entry is sent when its keyword is in the message. */
    sendable(entry: LoreState) {
        return this.live(entry.slot) !== undefined && !entry.off && (entry.home !== "module" || this.module === "on");
    }
    usable(slot: PageSlot | undefined): PageState | undefined {
        const page = slot && this.pages.get(slot);
        return page && this.memory && page.mode === "always" && !page.trashed ? page : undefined;
    }
    /** A record a person can act on now, its page and a relationship's other page included. */
    record(item: ItemId): RecordState | undefined {
        const record = this.records.get(item);
        if (!record || record.deleted || record.dropped || !this.usable(record.page)) return undefined;
        return record.part === "relationship" && !this.usable(record.to) ? undefined : record;
    }
    /** Whether the chat takes requests: nothing of it is in the trash and the connection has its credential. */
    get open() {
        return !this.chatTrashed && !this.characterTrashed && this.credential;
    }
    /** Whether the last action made a request that commits a section, so nothing changed since. */
    get requested() {
        return this.#last === "send" || this.#last === "reroll" || this.#last === "continue";
    }
    get assumedLifetime() {
        return this.world.assumedCacheMinutes * MINUTE;
    }
    /** Whether the last action asked for a compaction the next send has to carry out. */
    get compacting() {
        return this.#last === "compact" && this.#compaction === "now";
    }
    /** The page whose current state the last action deleted: a person may write another before the next send. */
    get emptied(): PageSlot | undefined {
        const last = this.#last === "recordDelete" ? this.#deleted : undefined;
        return last && this.records.get(last)?.part === "currentState" ? this.records.get(last)!.page : undefined;
    }
    /** The record the last action put back on its page: a person may delete it before the next send. */
    get undone(): ItemId | undefined {
        return this.#last === "dropUndo" ? this.#deleted : undefined;
    }
    /** An entry whose text could be sent at a position: its activation, its id and its lore budget decide nothing. */
    placeable(slot: LoreSlot): boolean {
        const entry = this.live(slot);
        const injected = this.world.lore.some(
            ({ slot: source, injectInto }) => injectInto && (source === slot || injectInto === slot),
        );
        const plain = entry?.keyword && entry.root === slot && !entry.fleeting && !injected;
        return Boolean(plain) && !this.world.versionB && !this.world.loreBudget && this.#sharing(slot).length === 0;
    }
    /** Whether the section of the current connection holds what an action is about. */
    holds(action: Action): boolean {
        const items = this.#sections[this.connection]?.items;
        if (!items) return false;
        if ("page" in action) return [...items.keys()].some((item) => item.startsWith(`${action.page}.`));
        if ("item" in action) return items.has(action.item);
        return "slot" in action && items.has(action.slot);
    }
    /** The action the chat needs before it can take the next send, if any. */
    repair(): Action | undefined {
        if (this.characterTrashed) return { type: "characterRestore" };
        if (this.chatTrashed) return { type: "chatRestore" };
        if (!this.credential) return { type: "credential", op: "replace", value: "" };
        return undefined;
    }

    /** Whether an action would do something, and the product would take it. */
    applies(action: Action): boolean {
        const sent = this.sends.length > 0;
        const trashed = this.chatTrashed || this.characterTrashed;
        switch (action.type) {
            case "characterRestore":
                return this.characterTrashed;
            case "chatRestore":
                return this.chatTrashed && !this.characterTrashed;
            case "advance":
                return sent && this.#last !== "advance";
            case "warming":
                return this.world.format === "claude" && this.warming !== action.on;
            case "credential":
                return action.op === "replace" || this.credential;
            case "connection":
                return this.connection !== action.to;
            case "seedEvent":
                return this.sends.includes(action.sourceAction);
        }
        if (trashed) return false;
        if (!this.memory && /^(record|fact|page)/.test(action.type)) return false;
        switch (action.type) {
            case "send":
                return this.open;
            case "reroll":
            case "continue":
            case "preview":
                return this.open && sent;
            case "ooc":
                return this.open && this.sends.includes(action.anchor);
            case "messageEdit":
            case "messageDelete":
                return this.sends.includes(action.send);
            case "restart":
            case "chatTrash":
            case "characterTrash":
                return sent;
            case "loreEdit":
            case "loreRename":
                return this.live(action.slot) !== undefined && !this.#frozen(action.slot);
            // An entry deleted while the chat has it switched off leaves an override without its entry, and every
            // later send is refused.
            case "loreDelete":
                return (
                    this.live(action.slot)?.off === false &&
                    !this.#frozen(action.slot) &&
                    // With its id left to an entry no send has seen, it reads as edited, not as deleted (G10).
                    !this.#sharing(action.slot).some(({ unsent }) => unsent)
                );
            // The chat has a switch for the character's own entries only.
            case "loreOff":
                return (
                    this.live(action.slot)?.off === false &&
                    this.lore.get(action.slot)?.home === "character" &&
                    this.#first(action.slot)
                );
            case "loreOn":
                return this.live(action.slot)?.off === true;
            // Not in a world with a second version, whose frozen entries keep the activation of the start, and not
            // for an entry another one is injected into or from. An entry with rules of its own stays in the section
            // when it becomes always active, and the sheet does not say whether its changed rules make an update.
            case "loreActivation": {
                const entry = this.live(action.slot);
                const injected = this.world.lore.some(
                    ({ slot, injectInto }) => injectInto && (slot === action.slot || injectInto === action.slot),
                );
                const always = action.to === "always";
                return (
                    entry?.keyed === true &&
                    entry.root === entry.slot &&
                    entry.keyword === always &&
                    !this.world.versionB &&
                    !entry.fleeting &&
                    !entry.atDepth &&
                    !injected
                );
            }
            case "memorySwitch":
                return sent && this.world.pages.length > 0 && this.memory !== action.on;
            case "loreRecreate": {
                const like = this.lore.get(action.like);
                return (
                    !this.lore.has(action.slot) &&
                    like !== undefined &&
                    // Text goes into an entry by its name, and no rule says whether a new one of that name gets it.
                    !this.world.lore.some(({ injectInto }) => injectInto === action.like) &&
                    !like.in.has(this.version) &&
                    !this.#frozen(action.like)
                );
            }
            case "loreTwin":
                return (
                    !this.lore.has(action.slot) &&
                    this.live(action.like)?.off === false &&
                    !this.lore.get(action.like)?.atDepth &&
                    // One more entry could be more than a generated lore budget holds at once.
                    !this.world.loreBudget &&
                    !this.#frozen(action.like)
                );
            case "moduleOff":
                return this.module === "on" && this.#moduleLore();
            case "moduleOn":
                return this.module === "off" && this.#moduleLore();
            case "moduleRemove":
                return this.module !== "removed" && this.#moduleLore();
            case "versionSwitch":
                return (
                    this.world.versionB !== undefined &&
                    this.version !== action.to &&
                    ![...this.lore.values()].some(({ off }) => off)
                );
            case "recordAdd":
                return this.#canAdd(action.page, action.record);
            case "recordEdit":
                return this.record(action.item) !== undefined;
            case "recordDelete": {
                const part = this.record(action.item)?.part;
                return part !== undefined && part !== "note";
            }
            case "writerDrop":
                return sent && ["goal", "condition"].includes(this.record(action.item)?.part ?? "");
            case "dropUndo": {
                const record = this.records.get(action.item);
                return record?.dropped === true && this.memory && this.usable(record.page) !== undefined;
            }
            case "factHide":
                return this.record(action.item)?.part === "fact" && !this.record(action.item)!.hidden;
            case "factShow":
                return this.record(action.item)?.hidden === true;
            case "pageMode": {
                const page = this.pages.get(action.page);
                return page !== undefined && !page.trashed && page.mode !== action.mode;
            }
            case "pageRename":
                return this.usable(action.page) !== undefined;
            case "pageTrash":
                return this.pages.get(action.page)?.trashed === false;
            case "pageRestore":
                return this.pages.get(action.page)?.trashed === true;
            case "setVar":
                return [...this.lore.values()].some((entry) => entry.reads === action.name && this.sendable(entry));
            case "compact": {
                const section = this.#sections[this.connection];
                if (!section || this.#compaction || this.connection !== this.#committedOn) return false;
                return action.when === "expiry" || (section.freeable && !this.#loreTouched);
            }
        }
    }

    /** Takes over an action that applies. */
    apply(action: Action): void {
        const index = this.#count++;
        this.#last = action.type;
        switch (action.type) {
            case "send":
                this.sends.push(index);
                this.#newest = action.keywords;
                this.#commit();
                break;
            case "reroll":
                this.#commit();
                break;
            case "continue":
                this.#newest = [];
                this.#commit();
                break;
            case "advance":
                this.#idle += action.ms;
                break;
            case "messageDelete":
                this.sends.splice(this.sends.indexOf(action.send), 1);
                break;
            case "loreEdit": {
                const entry = this.live(action.slot)!;
                entry.marker = action.marker;
                entry.reads = readsOf(action.text);
                entry.atDepth = action.at === "depth";
                break;
            }
            case "loreDelete": {
                const entry = this.lore.get(action.slot)!;
                if (entry.home === "module") entry.in.clear();
                else entry.in.delete(this.version);
                break;
            }
            case "loreRecreate":
            case "loreTwin": {
                const like = this.lore.get(action.like)!;
                this.lore.set(action.slot, {
                    ...like,
                    slot: action.slot,
                    id: action.type === "loreRecreate" ? action.id : action.sameId ? like.id : `lore-${action.slot}`,
                    reads: readsOf(action.text),
                    fleeting: undefined,
                    unsent: action.type === "loreTwin" && action.sameId,
                    in: new Set(like.home === "module" ? ["A", "B"] : [this.version]),
                    off: false,
                    marker: action.marker,
                });
                break;
            }
            case "loreOff":
            case "loreOn":
                this.lore.get(action.slot)!.off = action.type === "loreOff";
                break;
            case "loreActivation":
                this.lore.get(action.slot)!.keyword = action.to === "keyword";
                break;
            case "memorySwitch":
                this.memory = action.on;
                break;
            case "moduleOff":
            case "moduleOn":
            case "moduleRemove":
                this.module = ({ moduleOff: "off", moduleOn: "on", moduleRemove: "removed" } as const)[action.type];
                break;
            case "versionSwitch":
                this.version = action.to;
                break;
            case "recordAdd":
                this.#addRecord(action.page, action.record);
                break;
            case "recordEdit":
                Object.assign(this.records.get(action.item)!, { text: action.text, marker: action.marker });
                break;
            case "recordDelete":
                this.records.get(action.item)!.deleted = true;
                this.#deleted = action.item;
                break;
            case "writerDrop":
            case "dropUndo":
                this.records.get(action.item)!.dropped = action.type === "writerDrop";
                this.#deleted = action.item;
                break;
            case "factHide":
            case "factShow":
                this.records.get(action.item)!.hidden = action.type === "factHide";
                break;
            case "pageMode":
                this.pages.get(action.page)!.mode = action.mode;
                break;
            case "pageTrash":
            case "pageRestore":
                this.pages.get(action.page)!.trashed = action.type === "pageTrash";
                break;
            case "chatTrash":
            case "chatRestore":
                this.chatTrashed = action.type === "chatTrash";
                this.#forgetSections();
                break;
            case "characterTrash":
            case "characterRestore":
                this.characterTrashed = action.type === "characterTrash";
                break;
            case "restart":
                this.#forgetSections();
                break;
            case "setVar":
                this.vars[action.name] = action.value;
                break;
            case "connection":
                this.connection = action.to;
                break;
            case "warming":
                this.warming = action.on;
                break;
            case "credential":
                this.credential = action.op === "replace";
                break;
            case "compact":
                this.#compaction = action.when;
                break;
        }
        if (/^(lore|module|version)/.test(action.type)) this.#loreTouched = true;
    }

    /** Character version B is a snapshot of the start: its entries cannot be changed. */
    #frozen = (slot: LoreSlot) => this.version === "B" && this.lore.get(slot)?.home === "character";
    #sharing = (slot: LoreSlot) => {
        const id = this.lore.get(slot)?.id;
        return [...this.lore.values()].filter((one) => one.slot !== slot && one.id === id && this.live(one.slot));
    };
    /** Whether the chat's switch reaches this entry: it applies to the first of those that share an id. */
    #first = (slot: LoreSlot) => {
        const order = [...this.lore.keys()];
        return this.#sharing(slot).every((other) => order.indexOf(slot) < order.indexOf(other.slot));
    };
    #moduleLore = () => [...this.lore.values()].some(({ home, slot }) => home === "module" && this.live(slot));

    #addRecord(page: PageSlot, record: RecordSeed) {
        this.records.set(record.item, { ...record, page, hidden: false, deleted: false, dropped: false });
    }

    #canAdd(slot: PageSlot, { item, part, to }: RecordSeed) {
        const page = this.usable(slot);
        const old = this.records.get(item);
        const standing = [...this.records.values()].filter(({ deleted }) => !deleted);
        if (page?.kind !== "character" || (old && !old.deleted) || standing.length >= RECORDS_MAX) return false;
        if (part === "relationship") return to !== slot && this.usable(to)?.kind === "character";
        return part !== "fact" || standing.filter((r) => r.page === slot && r.part === "fact").length < FACTS_PER_PAGE;
    }

    #forgetSections() {
        this.#sections.A = this.#sections.B = null;
        this.#compaction = null;
    }

    /** A request that commits a section went out. */
    #commit() {
        for (const entry of this.lore.values()) entry.unsent = false;
        const now = new Map<string, string>();
        const allowed = new Set<string>();
        for (const entry of this.lore.values()) {
            if (!entry.keyword || entry.atDepth || !this.sendable(entry)) continue;
            allowed.add(entry.slot);
            if (this.#newest.includes(entry.root)) {
                now.set(entry.slot, entry.reads ? `${entry.marker} ${this.vars[entry.reads]}` : entry.marker);
            }
        }
        for (const { item, part, hidden, marker } of this.records.values()) {
            if (IN_FRONT.includes(part) || hidden || !this.record(item)) continue;
            allowed.add(item);
            now.set(item, marker);
        }
        const expired = this.#idle >= this.assumedLifetime;
        const held = this.#sections[this.connection];
        const continues =
            held &&
            this.#compaction !== "now" &&
            !(expired && (this.#compaction || this.world.policy.onCacheExpiry)) &&
            [...held.items.keys()].every((item) => allowed.has(item));
        if (continues) {
            const changed = [...now].some(([item, marker]) => held.items.get(item) !== marker);
            const keptOff = [...held.items.keys()].some((item) => !now.has(item));
            held.freeable ||= changed || keptOff;
            for (const [item, marker] of now) held.items.set(item, marker);
        } else {
            this.#sections[this.connection] = now.size ? { items: now, freeable: false } : null;
        }
        if (this.#compaction === "now" || expired) this.#compaction = null;
        this.#committedOn = this.connection;
        this.#idle = 0;
        this.#loreTouched = false;
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Choosing an action

const BLANK = { text: "", marker: "" };

/** Every action the state could take next, texts and names still blank. */
function candidates(state: Tracker): Action[] {
    const { world } = state;
    const all: Action[] = [
        { type: "reroll" },
        { type: "continue" },
        { type: "preview" },
        { type: "restart" },
        { type: "moduleOff" },
        { type: "moduleOn" },
        { type: "moduleRemove" },
        { type: "chatTrash" },
        { type: "chatRestore" },
        { type: "characterTrash" },
        { type: "characterRestore" },
        { type: "versionSwitch", to: state.version === "A" ? "B" : "A" },
        { type: "connection", to: state.connection === "A" ? "B" : "A" },
        { type: "warming", on: !state.warming },
        { type: "credential", op: "replace", value: "" },
        { type: "credential", op: "delete" },
        { type: "compact", when: "now" },
        { type: "compact", when: "expiry" },
        { type: "memorySwitch", on: !state.memory },
    ];
    // Exactly the lifetime counts as past it (R-15).
    const waits = new Set([2 * CLOCK_STEP, WARM_WAIT, state.assumedLifetime, state.assumedLifetime + CLOCK_STEP]);
    if (world.warming) waits.add(LONG_WAIT);
    // With automatic cache refresh, a wait too short for a warm request shows nothing.
    for (const ms of waits) if (!world.warming || ms >= WARM_WAIT) all.push({ type: "advance", ms });
    for (const anchor of state.sends) all.push({ type: "ooc", anchor, via: "preview" });
    for (const name of Object.keys(world.vars)) all.push({ type: "setVar", name, value: "" });
    const nextLore: LoreSlot = `L${state.lore.size + 1}`;
    for (const slot of state.lore.keys()) {
        all.push(
            { type: "loreEdit", slot, ...BLANK },
            { type: "loreRename", slot, comment: "" },
            { type: "loreDelete", slot },
            { type: "loreOff", slot },
            { type: "loreOn", slot },
            { type: "loreActivation", slot, to: state.lore.get(slot)!.keyword ? "always" : "keyword" },
            { type: "loreRecreate", slot: nextLore, like: slot, id: `lore-${nextLore}`, ...BLANK },
            { type: "loreTwin", slot: nextLore, like: slot, sameId: false, ...BLANK },
        );
    }
    for (const { item } of state.records.values()) {
        all.push(
            { type: "recordEdit", item, ...BLANK },
            { type: "recordDelete", item },
            { type: "factHide", item },
            { type: "factShow", item },
            { type: "writerDrop", item },
            { type: "dropUndo", item },
        );
    }
    for (const { slot: page, mode } of state.pages.values()) {
        all.push(
            { type: "pageMode", page, mode: mode === "always" ? "never" : "always" },
            { type: "pageRename", page, title: "" },
            { type: "pageTrash", page },
            { type: "pageRestore", page },
            { type: "recordAdd", page, record: { item: `${page}.identity`, part: "identity", ...BLANK } },
            { type: "recordAdd", page, record: { item: `${page}.state`, part: "currentState", ...BLANK } },
        );
        for (const part of ["goal", "condition", "fact"] as const) {
            // A deleted record's number is not used again.
            const used = [...state.records.values()].filter((r) => r.page === page && r.part === part).length;
            all.push({ type: "recordAdd", page, record: { item: `${page}.${part}.${used + 1}`, part, ...BLANK } });
        }
        for (const to of state.pages.keys()) {
            const record: RecordSeed = { item: `${page}.rel.${to}`, part: "relationship", to, ...BLANK };
            all.push({ type: "recordAdd", page, record });
        }
    }
    return all.filter((action) => state.applies(action));
}

/** Gives a chosen action its text, name or value. */
function filled(action: Action, state: Tracker, mint: Mint): Action {
    switch (action.type) {
        case "loreEdit":
            return { ...action, ...mint.text(state.lore.get(action.slot)?.reads) };
        case "loreRecreate":
        case "loreTwin":
        case "recordEdit":
            return { ...action, ...mint.text() };
        case "recordAdd":
            return { ...action, record: labelled({ ...action.record, ...mint.text() }, mint) };
        case "loreRename":
            return { ...action, comment: `Entry ${mint.label()}` };
        case "pageRename":
            return { ...action, title: mint.title() };
        case "setVar":
            return { ...action, value: mint.marker() };
        case "credential":
            return action.op === "replace" ? { ...action, value: mint.marker() } : action;
        default:
            return action;
    }
}
const labelled = (record: RecordSeed, mint: Mint): RecordSeed =>
    record.part === "goal" || record.part === "condition" ? { ...record, label: mint.label() } : record;

/** How much more often an action is drawn where it tells the most. */
function boost(type: ActionType, state: Tracker): number {
    // Only time brings a cache warm request, so a change is worth little there without a wait after it.
    if (type === "advance" && state.world.warming) return state.requested ? 4 : 12;
    // Neither uses the compaction up: the send after it has to carry it out.
    if (state.compacting && (type === "preview" || type === "ooc")) return 5;
    // What is put back before the next send reads as never gone; most of the time it should be seen gone first.
    if (type === "memorySwitch" && !state.memory) return 6;
    return 1;
}

function choose(state: Tracker, roll: () => number, weights: ActionWeights, oocAnswers: number): Action | undefined {
    const all = candidates(state);
    const { emptied } = state;
    const rewrite = all.find((action) => action.type === "recordAdd" && action.record.item === `${emptied}.state`);
    if (rewrite && roll() < 0.6) return rewrite;
    const undone = all.find((action) => action.type === "recordDelete" && action.item === state.undone);
    if (undone && roll() < 0.5) return undone;
    const byType = new Map<ActionType, Action[]>();
    for (const action of all) byType.set(action.type, [...(byType.get(action.type) ?? []), action]);
    const rows = [...byType.keys()].flatMap((type) =>
        type === "send" ? [] : [[type, weights[type] * boost(type, state)] as const],
    );
    const type = weighted(rows, roll());
    const targets = (type && byType.get(type)) ?? [];
    // A change to what was already sent tells more than one to what never was.
    const held = targets.filter((action) => state.holds(action));
    const action = type && pickOf(held.length > 0 && roll() < 0.7 ? held : targets, roll());
    if (action?.type === "ooc" && roll() < oocAnswers) return { ...action, via: "answer" };
    if (action?.type === "loreTwin" && roll() < 0.4) return { ...action, sameId: true };
    if (action?.type === "loreEdit" && state.placeable(action.slot) && roll() < 0.15) return { ...action, at: "depth" };
    if (action?.type === "advance" && state.warming && action.ms >= WARM_WAIT && roll() < 0.2) {
        return { ...action, warm: roll() < 0.5 ? "refused" : "unproductive" };
    }
    return action;
}

type Send = Extract<Action, { type: "send" }>;

/** A message names most entries it can activate, and now and then one that is off or gone: that one must stay out. */
function sendAction(state: Tracker, roll: () => number, replies: Partial<Record<ReplyScript, number>>): Send {
    const keywords = state.world.lore
        .filter(({ slot, activation }) => {
            const chance = roll();
            if (activation === "always") return false;
            const reachable = [...state.lore.values()].some((entry) => entry.root === slot && state.sendable(entry));
            return chance < (reachable ? 0.6 : 0.3);
        })
        .map(({ slot }) => slot);
    let reply = weighted(Object.entries(replies) as [ReplyScript, number][], roll()) ?? "ok";
    if (reply === "ok" && state.world.warming) {
        const usage = roll();
        if (usage < 0.18) reply = usage < 0.06 ? "uncached" : usage < 0.12 ? "cacheRead" : "cacheWrite";
    }
    return { type: "send", keywords, reply, ...(roll() < 0.12 && { takesMs: SLOW_REPLY }) };
}

// ---------------------------------------------------------------------------------------------------------------
// Patterns that chance alone almost never draws: several steps in a row that only together show a defect

/** What one round of a pattern does before its message, and the keywords of the message. */
type PatternRound = { actions: Action[]; keywords: LoreSlot[] };
type Pattern = "none" | "memoryJoins" | "manyChanges" | "removedName" | "rendersAnew" | "scheduleAcross";

/** The rounds a pattern takes over from the first one on; undefined where the world has not what it needs. */
function patternRound(pattern: Pattern, state: Tracker, round: number): PatternRound | undefined {
    const { world } = state;
    const free = world.lore.filter(
        ({ slot, activation, injectInto }) =>
            activation !== "always" && !injectInto && !world.lore.some((other) => other.injectInto === slot),
    );
    const [first, second] = free.map(({ slot }) => slot);
    if (!first) return undefined;
    const edit = (slot: LoreSlot): Action => ({ type: "loreEdit", slot, ...BLANK });
    const person = [...state.pages.values()].find(({ kind }) => kind === "character")?.slot;
    const item: ItemId = `${person}.state`;
    const reword: Action = { type: "recordEdit", item, ...BLANK };
    switch (pattern) {
        case "none":
            return undefined;
        // A base of lore only, the first memory in an update, and that memory changed in a later one (M-30).
        case "memoryJoins": {
            if (!person || round < 1 || round > 4) return undefined;
            const hide = [...state.pages.keys()].map((page): Action => ({ type: "pageMode", page, mode: "never" }));
            const show: Action = { type: "pageMode", page: person, mode: "always" };
            return { actions: [hide, [show], [reword], [reword]][round - 1], keywords: [first] };
        }
        // Three changes of one record or entry between two sends (M-09, L-07).
        case "manyChanges": {
            if (round !== 2) return undefined;
            if (!person) return { actions: [edit(first), edit(first), edit(first)], keywords: [first] };
            const again: RecordSeed = { item, part: "currentState", ...BLANK };
            const anew: Action = { type: "recordAdd", page: person, record: again };
            return { actions: [reword, { type: "recordDelete", item }, anew], keywords: [first] };
        }
        // An entry no send has carried yet, after another one was marked removed (L-17).
        case "removedName":
            if (!second || round > 2) return undefined;
            return [
                { actions: [], keywords: [first] },
                { actions: [edit(first)], keywords: [] },
                { actions: [], keywords: [second] },
            ][round];
        // A kept entry whose variable changes while it is off, under a lore budget that both texts outgrow (T-01).
        case "rendersAnew": {
            const reader = world.lore.find(({ reads }) => reads);
            if (!reader || round > 1) return undefined;
            if (round === 0) return { actions: [], keywords: free.map(({ slot }) => slot) };
            return { actions: [{ type: "setVar", name: reader.reads!, value: "" }], keywords: [] };
        }
        // A compaction scheduled on one connection, and an update sent on the other before it is due (R-10).
        case "scheduleAcross": {
            const to = (which: "A" | "B"): Action => ({ type: "connection", to: which });
            const wait: Action = { type: "advance", ms: Math.max(state.assumedLifetime + CLOCK_STEP, WARM_WAIT) };
            const actions = [
                [],
                [to("B")],
                [to("A"), edit(first)],
                [{ type: "compact", when: "expiry" }, to("B")] as Action[],
                [to("A"), wait],
            ][round];
            return actions && { actions, keywords: [first] };
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The arbitraries. Biased values would favor the ends of every range, and one seed runs once.

const roll32 = fc.integer({ min: 0, max: 0xffff_ffff });
const share = (percent: number) => fc.integer({ min: 0, max: 99 }).map((n) => n < percent);
const LIMITS_OFF = { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null };

const policyArbitrary: fc.Arbitrary<World["policy"]> = fc
    .record({
        limits: fc.oneof(
            { weight: 5, arbitrary: fc.constant({}) },
            { weight: 2, arbitrary: fc.constantFrom(2, 3).map((patchCount) => ({ patchCount })) },
            { weight: 2, arbitrary: fc.constantFrom(1, 2).map((itemChanges) => ({ itemChanges })) },
            // Names, tags and the guidance sentence outweigh the short texts, so that low limits alone are reached.
            { weight: 2, arbitrary: fc.constantFrom(2, 4, 8).map((stalePercent) => ({ stalePercent })) },
            { weight: 2, arbitrary: fc.constantFrom(300, 400, 550).map((patchTokens) => ({ patchTokens })) },
        ),
        onCacheExpiry: fc.boolean(),
    })
    .map(({ limits, onCacheExpiry }) => ({ ...LIMITS_OFF, ...limits, onCacheExpiry }));

const characterArbitrary = fc.record({
    identity: share(25),
    goals: fc.integer({ min: 0, max: 2 }),
    condition: share(40),
    facts: fc.integer({ min: 0, max: 2 }),
    relationship: share(50),
});

type CharacterDraw = typeof characterArbitrary extends fc.Arbitrary<infer T> ? T : never;

const worldArbitrary = fc.record({
    claude: share(30),
    warming: share(85),
    policy: policyArbitrary,
    assumedCacheMinutes: fc.constantFrom(2, 5, 10),
    always: share(50),
    keywords: fc.integer({ min: 1, max: 3 }),
    /** The entry that reads the chat variable; past the last one, none does. */
    reads: fc.integer({ min: 0, max: 7 }),
    characters: fc.oneof(
        { weight: 1, arbitrary: fc.constant<CharacterDraw[]>([]) },
        { weight: 4, arbitrary: fc.array(characterArbitrary, { minLength: 1, maxLength: 2, size: "max" }) },
    ),
    note: share(35),
    moduleEntry: share(60),
    versionB: share(60),
    /** The last keyword entry goes into the one before it (`@@inject_lore`). */
    injected: share(25),
    /** The first keyword entry may not be kept while it is off. */
    fleeting: share(15),
    /** Nor may the text the injecting entry leaves in its target. */
    fleetingSource: share(30),
    /** A change of the connection moves the main model alone. */
    auxiliaryStays: share(50),
    /** The lore budget: what it holds above all entries at once; above 60, no budget near the content. */
    spare: fc.integer({ min: 0, max: 300 }),
    pattern: fc.oneof(
        { weight: 15, arbitrary: fc.constant<Pattern>("none") },
        {
            weight: 8,
            arbitrary: fc.constantFrom<Pattern[]>("memoryJoins", "manyChanges", "removedName", "rendersAnew"),
        },
        { weight: 1, arbitrary: fc.constant<Pattern>("scheduleAcross") },
    ),
});
/** The longest text `Mint` makes: a marker and two words. A variable's value adds a space and a marker. */
const LONGEST_TEXT = 7 + 2 * (1 + Math.max(...FILLER.map(({ length }) => length)));
type WorldDraw = typeof worldArbitrary extends fc.Arbitrary<infer T> ? T : never;

function buildWorld(draw: WorldDraw, mint: Mint, weights: ActionWeights): World {
    const lore: LoreSeed[] = [];
    const count = draw.keywords + (draw.always ? 1 : 0);
    const withModule = draw.moduleEntry && weights.moduleOff + weights.moduleRemove > 0;
    for (let i = 0; i < count; i++) {
        const slot: LoreSlot = `L${i + 1}`;
        const always = draw.always && i === 0;
        const injectInto: LoreSlot | undefined =
            draw.injected && draw.keywords > 1 && i === count - 1 ? `L${i}` : undefined;
        const fleeting =
            draw.fleeting && !always && i === (draw.always ? 1 : 0) && !(draw.injected && draw.keywords === 2);
        // The driver and the model write an injected text as it is.
        const reads = draw.reads === i && !injectInto ? "mood" : undefined;
        lore.push({
            slot,
            id: `lore-${slot}`,
            comment: `Entry ${mint.label()}`,
            home: withModule && i === count - 1 ? "module" : "character",
            activation: always ? "always" : { keyword: KEYWORDS[i] },
            ...mint.text(reads),
            ...(reads && { reads }),
            ...(injectInto && { injectInto }),
            ...((injectInto ? draw.fleetingSource : fleeting) && { fleeting: true }),
        });
    }
    const pages: PageSeed[] = draw.characters.map((character, i) => {
        const slot: PageSlot = `P${i + 1}`;
        const record = (name: string, part: RecordSeed["part"], to?: PageSlot): RecordSeed =>
            labelled({ item: `${slot}.${name}`, part, ...(to && { to }), ...mint.text() }, mint);
        const records = [record("state", "currentState")];
        if (character.identity) records.push(record("identity", "identity"));
        for (let n = 1; n <= character.goals; n++) records.push(record(`goal.${n}`, "goal"));
        if (character.condition) records.push(record("condition.1", "condition"));
        for (let n = 1; n <= character.facts; n++) records.push(record(`fact.${n}`, "fact"));
        const other: PageSlot = i === 0 ? "P2" : "P1";
        if (character.relationship && draw.characters.length === 2) {
            records.push(record(`rel.${other}`, "relationship", other));
        }
        return { slot, title: mint.title(), kind: "character", mode: "always", records };
    });
    if (draw.note) {
        const slot: PageSlot = `P${pages.length + 1}`;
        const records: RecordSeed[] = [{ item: `${slot}.note`, part: "note", ...mint.text() }];
        pages.push({ slot, title: mint.title(), kind: "note", mode: "always", records });
    }
    const world: World = {
        format: draw.claude ? "claude" : "openai",
        warming: draw.claude && draw.warming,
        policy: draw.policy,
        assumedCacheMinutes: draw.assumedCacheMinutes,
        lore,
        pages,
        vars: lore.some(({ reads }) => reads) ? { mood: mint.marker() } : {},
        credential: mint.marker(),
    };
    const [other, missing] = lore.filter(({ home, activation }) => home === "character" && activation !== "always");
    if (draw.versionB && weights.versionSwitch > 0 && other && !lore.some(({ injectInto }) => injectInto)) {
        world.versionB = { [other.slot]: mint.text(), ...(missing && { [missing.slot]: null }) };
    }
    if (draw.auxiliaryStays) world.auxiliaryStays = true;
    // A budget no set of active entries can exceed, so that only what the section still carries does (R-07).
    const tight = draw.pattern === "rendersAnew" && lore.some(({ reads }) => reads);
    if (draw.spare <= 60 || tight) {
        const most = lore.reduce((sum, { reads }) => sum + LONGEST_TEXT + (reads ? 8 : 0), 0);
        world.loreBudget = most + (tight ? draw.spare % 16 : draw.spare);
    }
    return world;
}

const roundsArbitrary = fc.array(
    fc.record({
        // Two changes meet more often than none, because most rules are about a change before a request.
        changes: fc.constantFrom(0, 1, 1, 2, 2, 2),
        rolls: fc.tuple(roll32, roll32),
        send: roll32,
    }),
    { minLength: 3, maxLength: 6, size: "max" },
);

/**
 * Three to six sends with up to two changes before each but the first, ending with a send; a round of a pattern has the
 * changes the pattern asks for. A chat left unable to
 * send (its credential deleted, or itself in the trash) gets the one action that repairs it on top of the two.
 */
export function sequenceArbitrary(options: GeneratorOptions = {}): fc.Arbitrary<Sequence> {
    const weights: ActionWeights = { ...TIER_1, ...options.weights };
    const replies = options.replies ?? { ok: 1 };
    return fc.noBias(
        fc.record({ rounds: roundsArbitrary, world: worldArbitrary }).map(({ rounds, world: draw }) => {
            const mint = new Mint();
            const world = buildWorld(draw, mint, weights);
            const state = new Tracker(world);
            const actions: Action[] = [];
            const push = (action: Action) => {
                actions.push(action);
                state.apply(action);
            };
            rounds.forEach(({ changes, rolls, send }, round) => {
                const scripted = patternRound(draw.pattern, state, round);
                for (const action of scripted?.actions ?? []) {
                    if (state.applies(action)) push(filled(action, state, mint));
                }
                for (const roll of round === 0 || scripted ? [] : rolls.slice(0, changes)) {
                    const action = choose(state, spin(roll), weights, options.oocAnswers ?? 0);
                    if (action) push(filled(action, state, mint));
                }
                for (let repair = state.repair(); repair; repair = state.repair()) push(filled(repair, state, mint));
                const message = sendAction(state, spin(send), replies);
                push(scripted ? { ...message, keywords: scripted.keywords } : message);
            });
            return { world, actions };
        }),
    );
}

/** Markers set aside for one sequence. No sequence comes near it. */
const MARKERS_EACH = 128;
const MARKERS_ALL = 36 ** 4;

/**
 * The sequence of a seed. Its markers are its own among those of the 13,000 seeds around it, so that a text left over
 * from another sequence of the same run cannot pass for one of this one.
 */
export function sequenceOf(seed: number, options?: GeneratorOptions): Sequence {
    const [sequence] = fc.sample(sequenceArbitrary(options), { seed, numRuns: 1 });
    const first = (seed * MARKERS_EACH) % (MARKERS_ALL - (MARKERS_ALL % MARKERS_EACH));
    const own = JSON.stringify(sequence).replace(/Mk([0-9a-z]{4})x/g, (_all, digits: string) => {
        return `Mk${(first + parseInt(digits, 36)).toString(36).padStart(4, "0")}x`;
    });
    return JSON.parse(own);
}

/**
 * The same sequence with messages of the chat rewritten and deleted in between, and rerolls after some of it. The
 * template of the shipped layout has the chat in front of the card, so these decide whether a section goes on. They
 * are put in afterwards: drawing them would make every seed another sequence.
 */
export function withMessageEdits(sequence: Sequence, seed: number): Sequence {
    const roll = spin(seed ^ 0x5bd1e995);
    const moved = new Map<number, number>();
    const sends: number[] = [];
    const actions: Action[] = [];
    sequence.actions.forEach((action, index) => {
        if (action.type === "send" && sends.length > 0 && roll() < 0.45) {
            const what = roll();
            const send = roll() < 0.6 ? sends.at(-1)! : pickOf(sends, roll());
            if (what < 0.4 && sends.length > 1) {
                actions.push({ type: "messageDelete", send });
                sends.splice(sends.indexOf(send), 1);
                if (roll() < 0.4) actions.push({ type: "reroll" });
            } else if (what < 0.7 || sends.length < 2) {
                actions.push({ type: "messageEdit", send, part: "message" });
                if (roll() < 0.4) actions.push({ type: "reroll" });
            } else {
                // The newest message in front of the card on a reroll: nothing else there tells the change.
                actions.push({ type: "messageEdit", send: sends.at(-2)!, part: "reply" });
                if (roll() < 0.8) actions.push({ type: "reroll" });
            }
        }
        moved.set(index, actions.length);
        if (action.type === "send") sends.push(actions.length);
        if (action.type === "ooc") actions.push({ ...action, anchor: moved.get(action.anchor)! });
        else if (action.type === "seedEvent") {
            actions.push({ ...action, sourceAction: moved.get(action.sourceAction)! });
        } else actions.push(action);
    });
    return project({ world: sequence.world, actions }, () => true);
}

// ---------------------------------------------------------------------------------------------------------------
// What is left of a sequence when parts of it go

/**
 * The sequence with only the actions `keep` accepts, over `world`. Anchors follow their send to its new index, and
 * an action goes too when what it needs went: its anchor, its entry, the switch it turns back.
 */
export function project(
    sequence: Sequence,
    keep: (action: Action, index: number) => boolean,
    world: World = sequence.world,
): Sequence {
    const slots = new Set(world.lore.map(({ slot }) => slot));
    const state = new Tracker(world);
    const moved = new Map<number, number>();
    const actions: Action[] = [];
    sequence.actions.forEach((original, index) => {
        if (!keep(original, index)) return;
        let action = original;
        if (action.type === "send") action = { ...action, keywords: action.keywords.filter((slot) => slots.has(slot)) };
        if (action.type === "ooc") action = { ...action, anchor: moved.get(action.anchor) ?? -1 };
        if (action.type === "messageEdit" || action.type === "messageDelete") {
            action = { ...action, send: moved.get(action.send) ?? -1 };
        }
        if (action.type === "seedEvent") action = { ...action, sourceAction: moved.get(action.sourceAction) ?? -1 };
        if (!state.applies(action)) return;
        moved.set(index, actions.length);
        actions.push(action);
        state.apply(action);
    });
    return { world, actions };
}

/** Which seeds or which stored case a run was asked for. */
export type Selection = { seeds: number[] } | { casePath: string };

/**
 * Seeds that between them cover both formats, warming, lore, memory and a wait past the warm interval, chosen among
 * the first 200 for the number of planted product defects they notice. Another generator version needs others.
 */
export const PINNED_SEEDS: readonly number[] = [11, 99, 112, 114, 117];

/** The layout a sweep was asked for (`DYNAMIC_LAYOUT`). */
export function layoutOf({ DYNAMIC_LAYOUT = "front" }: Record<string, string | undefined>): Layout {
    if (DYNAMIC_LAYOUT === "front" || DYNAMIC_LAYOUT === "shipped") return DYNAMIC_LAYOUT;
    throw new Error("DYNAMIC_LAYOUT takes front or shipped");
}

export function selectionOf(env: Record<string, string | undefined>): Selection {
    const { DYNAMIC_CASE, DYNAMIC_SEED, DYNAMIC_SEEDS } = env;
    if (DYNAMIC_CASE) return { casePath: DYNAMIC_CASE };
    if (!DYNAMIC_SEED && !DYNAMIC_SEEDS) return { seeds: [...PINNED_SEEDS] };
    const range = /^(\d+)(?:-(\d+))?$/.exec(DYNAMIC_SEED || DYNAMIC_SEEDS || "");
    const first = Number(range?.[1]);
    const last = Number(range?.[2] ?? first);
    if (!range || last < first || last > 0x7fff_ffff) {
        throw new Error("DYNAMIC_SEED takes one number, such as 4711, and DYNAMIC_SEEDS a range, such as 4000-4199");
    }
    return { seeds: Array.from({ length: last - first + 1 }, (_, i) => first + i) };
}
