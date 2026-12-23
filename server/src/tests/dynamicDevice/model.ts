// The reference model: folds the action list into the state of every item and says, for each recorded request, what
// it must hold, may hold and must not hold, and why its section may be composed anew. Everything comes from the rule
// sheet, the format sheet and the actions; from the recording it takes only facts the reader supplies (whether the
// section extends the previous committed one, that section's own figures, when requests were made).
//
// Words used here: an item is *held* by a connection when the section last committed there carries it; a version is
// *shown* when it is the item's latest one there; `null` shown means the item was marked removed.

import {
    continuesSection,
    GUIDANCE_SENTENCE,
    holdsVersion,
    measureSection,
    type ModelVersion,
    type ParsedSection,
    parseSection,
    PRECEDENCE_SENTENCE,
    readItems,
    type Registry,
    requestPieces,
    sectionEntries,
    type SectionFigures,
} from "./reader.ts";
import type { GapId, RuleId } from "./rules.ts";
import type {
    Action,
    Claim,
    Expectation,
    ItemId,
    LoreSlot,
    PageSlot,
    RecordSeed,
    RequestRecord,
    RequiredRequest,
    Trace,
} from "./types.ts";

export type Limits = {
    /** The lore budget in characters (format sheet W-3). Fixed budget cases pass their own. */
    loreBudget: number;
};
export const FIXED_WORLD_LIMITS: Limits = { loreBudget: 100_000 };

/** The first warm request leaves inside this time after its send (contract, decision 9). */
export const WARM_WITHIN_MS = 320_000;

/** What the checks need beside an `Expectation`. */
export type RequestFacts = {
    /** The last request of the connection whose section was committed. */
    previous: RequestRecord | null;
    parsed: ParsedSection;
    previousParsed: ParsedSection | null;
    newBase: boolean;
    /** Section items that are active on this request: what else the section reads as current is kept while off. */
    active: ReadonlySet<ItemId>;
};

export type ModelResult = {
    expectations: Expectation[];
    required: RequiredRequest[];
    facts: RequestFacts[];
    registry: Registry;
};

type Cause = Expectation["causes"][number];
type Touch = { rule: RuleId; because: number };
type Withdrawal = Touch & {
    how: "deleted" | "off" | "module" | "version" | "never" | "hidden" | "trash" | "rekeyed" | "credential";
};
type Text = { text: string; marker: string };

type Version = ModelVersion & {
    key: string;
    textIndex: number;
    /** The injected texts, as `item#textIndex`. */
    sources: string[];
    /** The chat variable's value, or the title of the other page. */
    value: string;
    /** The text as the section shows it, its label included. */
    body: string;
    revoked?: Withdrawal;
};

type Common = {
    item: ItemId;
    texts: Text[];
    touch: Touch;
    /** Index of the action that created it, -1 for the world. */
    created: number;
    deleted?: Withdrawal;
};
type LoreItem = Common & {
    kind: "lore";
    home: "character" | "module";
    id: string;
    comment: string;
    renamed: boolean;
    keyword: string | null;
    injectInto?: LoreSlot;
    reads?: string;
    /** The text's index in each character version; null when that version lacks the entry. */
    at: { A: number | null; B: number | null };
    /** Deleted from one character version alone. */
    deletedAt?: Partial<Record<"A" | "B", Withdrawal>>;
    off?: Withdrawal;
};
type MemoryItem = Common & {
    kind: "memory";
    page: PageSlot | null;
    part: RecordSeed["part"] | "event";
    label?: string;
    to?: PageSlot;
    hidden?: Withdrawal;
    /** For an event: the send its source belongs to. */
    source?: number;
};
type Item = LoreItem | MemoryItem;
type Page = {
    slot: PageSlot;
    title: string;
    titles: string[];
    renamed?: number;
    never?: Withdrawal;
    trash?: Withdrawal;
};

type Held = {
    versions: Set<Version>;
    shown: Version | null;
    changes: number;
    /** Versions an open question covers from here on. */
    gaps: Map<Version, GapId>;
};
type Connection = {
    previous: RequestRecord | null;
    parsed: ParsedSection | null;
    held: Map<ItemId, Held>;
    front: Map<ItemId, { version: Version; because: number }>;
    /** Why there is no section to continue, once one was lost. */
    lost: number;
    compact: { when: "now" | "expiry"; because: number; sure: boolean } | null;
    /** A page title changed since the base was composed. */
    renamed: boolean;
    /** An action whose effect on the section is an open question. */
    maybeRevoked: number | null;
    maybeLost: number | null;
};

/** An item on one request. */
type View = {
    item: Item;
    withdrawn: Withdrawal | null;
    undecided: { gap: GapId; because: number } | null;
    front: boolean;
    active: boolean;
    current: Version | null;
};
/** What an update has to say about a held or new item. */
type Transition = { to: Version | null; first: boolean; rule: RuleId };

type Registration = {
    seq: number;
    action: number;
    at: number;
    ended: Touch | null;
    /** Content withdrawn while it was registered, restored later or not. */
    tainted: Map<ItemId, Touch>;
    quiet: boolean;
    sure: boolean;
    demanded: boolean;
    warms: number;
};

const freshConnection = (because: number): Connection => ({
    previous: null,
    parsed: null,
    held: new Map(),
    front: new Map(),
    lost: because,
    compact: null,
    renamed: false,
    maybeRevoked: null,
    maybeLost: null,
});

const PREPARED_ONLY = new Set(["preview", "oocPreview"]);
const ROUNDS = new Set(["send", "reroll", "continue", "autoContinue", "toolFollowUp", "retry"]);

class Model {
    readonly registry = new Map<ItemId, Version[]>();
    readonly required: RequiredRequest[] = [];
    private readonly items = new Map<ItemId, Item>();
    private readonly pages = new Map<PageSlot, Page>();
    private readonly vars: Record<string, string>;
    private readonly connections = { A: freshConnection(-1), B: freshConnection(-1) };
    private connection: "A" | "B" = "A";
    private lastCommitted: "A" | "B" = "A";
    private character: { at: "A" | "B"; because: number } = { at: "A", because: -1 };
    private module: Withdrawal | null = null;
    private warming: { on: boolean; because: number };
    private registration: Registration | null = null;
    /** The key both connections use now; undefined once deleted. */
    private credential: string | undefined;
    private folded = 0;
    /** Index of the last send, whose exchange the newest messages belong to. */
    private turn = -1;
    /** Index of the last wait: only that makes time pass. */
    private waited = -1;
    private keywords: LoreSlot[] = [];
    private scan: { action: number; keywords: LoreSlot[] } = { action: -1, keywords: [] };
    /** Which versions were active on which exchange. */
    private readonly activations: { turn: number; item: ItemId; version: Version }[] = [];

    private readonly trace: Trace;
    private readonly limits: Limits;

    constructor(trace: Trace, limits: Limits) {
        this.trace = trace;
        this.limits = limits;
        const { world } = trace.sequence;
        this.vars = { ...world.vars };
        this.warming = { on: world.warming, because: -1 };
        this.credential = world.credential;
        this.credentialVersion(world.credential);
        for (const seed of world.lore) {
            const other = world.versionB?.[seed.slot];
            const texts: Text[] = [{ text: seed.text, marker: seed.marker }];
            if (other) texts.push(other);
            this.items.set(seed.slot, {
                kind: "lore",
                item: seed.slot,
                home: seed.home,
                id: seed.id,
                comment: seed.comment,
                renamed: false,
                keyword: seed.activation === "always" ? null : seed.activation.keyword,
                injectInto: seed.injectInto,
                reads: seed.reads,
                texts,
                at: { A: 0, B: other === undefined ? 0 : other ? 1 : null },
                touch: { rule: "L-24", because: -1 },
                created: -1,
            });
        }
        for (const seed of world.pages) {
            this.pages.set(seed.slot, { slot: seed.slot, title: seed.title, titles: [seed.title] });
            for (const record of seed.records) this.addRecord(seed.slot, record, -1);
        }
        for (const item of this.items.values()) this.register(item);
    }

    // -- State ------------------------------------------------------------------------------------------------

    private lore(slot: LoreSlot): LoreItem | undefined {
        const item = this.items.get(slot);
        return item?.kind === "lore" ? item : undefined;
    }

    private loreItems(): LoreItem[] {
        return [...this.items.values()].filter((item): item is LoreItem => item.kind === "lore");
    }

    private addRecord(page: PageSlot, record: RecordSeed, because: number) {
        const old = this.items.get(record.item);
        const item: MemoryItem = {
            kind: "memory",
            item: record.item,
            page,
            part: record.part,
            label: record.label,
            to: record.to,
            // Earlier texts of a record a person deleted keep their place, so their versions stay withdrawn.
            texts: [...(old?.texts ?? []), { text: record.text, marker: record.marker }],
            touch: { rule: "M-04", because },
            created: because,
        };
        this.items.set(record.item, item);
        if (because >= 0) this.register(item);
    }

    /** Whether the entry is stored once per character version: a change then reaches the active version alone. */
    private versioned(item: Pick<LoreItem, "home">): boolean {
        return item.home === "character" && this.trace.sequence.world.versionB !== undefined;
    }

    /** The chat variable this text of the entry reads. */
    private readBy(item: LoreItem, textIndex: number): string | undefined {
        return item.reads && item.texts[textIndex].text.includes(`{{getvar::${item.reads}}}`) ? item.reads : undefined;
    }

    private textIndex(item: Item): number | null {
        return item.kind === "lore" ? item.at[this.character.at] : item.texts.length - 1;
    }

    /** The version an item's present text makes, with the given injected texts. Created on first sight. */
    private register(item: Item, sources: string[] = [], textIndex = this.textIndex(item)): Version | null {
        if (textIndex === null) return null;
        const source = item.texts[textIndex];
        let value = "";
        let text = source.text;
        let body: string;
        const needles = [source.marker];
        if (item.kind === "lore") {
            const reads = this.readBy(item, textIndex);
            if (reads) {
                value = this.vars[reads] ?? "";
                text = text.replaceAll(`{{getvar::${reads}}}`, value);
                if (value) needles.push(value);
            }
            for (const ref of sources) {
                const [slot, index] = ref.split("#");
                const injected = this.items.get(slot)!.texts[Number(index)];
                needles.push(injected.marker);
                text += `\n${injected.text}`;
            }
            body = text;
        } else if (item.part === "relationship") {
            value = this.pages.get(item.to!)?.title ?? "";
            needles.push(`${value}: `);
            body = `${value}: ${text}`;
        } else if (item.part === "goal" || item.part === "condition") body = `${item.label}: ${text}`;
        else if (item.part === "fact") body = `fact: "${text}"`;
        else body = text;
        const key = JSON.stringify([textIndex, value, sources]);
        const versions = this.registry.get(item.item) ?? [];
        this.registry.set(item.item, versions);
        const known = versions.find((version) => version.key === key);
        if (known) return known;
        const rendered = item.kind === "lore" && value && versions.some((version) => version.textIndex === textIndex);
        const version: Version = {
            item: item.item,
            version: versions.length + 1,
            owner: item.kind,
            marker: rendered ? value : source.marker,
            text,
            needles,
            key,
            textIndex,
            sources,
            value,
            body,
        };
        versions.push(version);
        return version;
    }

    /** The other live entries with this entry's stored id: such an entry is keyed by its fields (L-09). */
    private twins(item: LoreItem): LoreItem[] {
        return this.loreItems().filter(
            (other) => other !== item && !other.deleted && other.at[this.character.at] !== null && other.id === item.id,
        );
    }

    private pageWithdrawal(slot: PageSlot | null | undefined): Withdrawal | null {
        const page = slot ? this.pages.get(slot) : undefined;
        return page?.never ?? page?.trash ?? null;
    }

    private withdrawal(item: Item): Withdrawal | null {
        if (item.deleted) return item.deleted;
        if (item.kind === "lore") {
            if (item.off) return item.off;
            if (item.home === "module" && this.module) return this.module;
            if (item.at[this.character.at] === null) {
                const deleted = item.deletedAt?.[this.character.at];
                if (deleted) return deleted;
                return { rule: "L-15", because: this.character.because, how: "version" };
            }
            return null;
        }
        if (item.hidden) return item.hidden;
        const page = this.pageWithdrawal(item.page);
        if (page) return page;
        // A page set to `never` may not be named by another item either.
        return (item.to && this.pages.get(item.to)?.never) || null;
    }

    /** Why this version may not be sent: its own withdrawal, or that of a text injected into it (L-22). */
    private versionWithdrawal(version: Version): Withdrawal | null {
        if (version.revoked) return version.revoked;
        for (const ref of version.sources) {
            const source = this.items.get(ref.split("#")[0])!;
            const gone = this.withdrawal(source);
            if (gone) return { ...gone, rule: "L-22" };
        }
        return null;
    }

    private markGap(item: ItemId, gap: GapId) {
        for (const connection of Object.values(this.connections)) {
            const held = connection.held.get(item);
            for (const version of held?.versions ?? []) {
                if (!held!.gaps.has(version)) held!.gaps.set(version, gap);
            }
        }
    }

    private touchTargets(source: LoreItem, rule: RuleId, because: number) {
        const target = source.injectInto && this.lore(source.injectInto);
        if (target) target.touch = { rule, because };
    }

    private taint(items: Item[], touch: Touch) {
        for (const item of items) this.registration?.tainted.set(item.item, touch);
    }

    private endRegistration(rule: RuleId, because: number) {
        if (this.registration && !this.registration.ended) this.registration.ended = { rule, because };
    }

    private loseSections(because: number) {
        this.connections.A = freshConnection(because);
        this.connections.B = freshConnection(because);
    }

    // -- Actions ----------------------------------------------------------------------------------------------

    /** Applies every action up to and including `index`. */
    foldTo(index: number) {
        const { actions } = this.trace.sequence;
        for (; this.folded <= index && this.folded < actions.length; this.folded += 1) {
            const outcome = this.trace.outcomes.find((one) => one.index === this.folded);
            if (outcome?.result !== "applied") continue;
            const action = actions[this.folded];
            if (this.registration && action.type !== "advance" && action.type !== "preview") {
                this.registration.quiet = false;
            }
            this.apply(action, this.folded, outcome.at);
        }
    }

    private apply(action: Action, index: number, at: number) {
        switch (action.type) {
            case "send":
                this.turn = index;
                this.keywords = action.keywords;
                return;
            case "reroll":
            case "continue":
            case "preview":
            case "ooc":
                return;
            case "advance":
                this.waited = index;
                this.demandWarm(at);
                return;
            case "loreEdit": {
                const item = this.lore(action.slot);
                if (!item) return;
                const shared = this.twins(item).length > 0;
                if (shared) this.revokeAll(item, { rule: "L-09", because: index, how: "rekeyed" });
                item.texts.push({ text: action.text, marker: action.marker });
                const textIndex = item.texts.length - 1;
                if (this.versioned(item)) item.at[this.character.at] = textIndex;
                else item.at = { A: textIndex, B: textIndex };
                item.touch = { rule: shared ? "L-09" : "L-07", because: index };
                this.touchTargets(item, "L-23", index);
                this.register(item);
                return;
            }
            case "loreRename": {
                const item = this.lore(action.slot);
                if (!item) return;
                item.comment = action.comment;
                item.renamed = true;
                item.touch = { rule: "L-10", because: index };
                if (this.twins(item).length > 0) {
                    this.markGap(item.item, "G15");
                    this.maybeRevoke(item.item, index);
                }
                return;
            }
            case "loreDelete": {
                const item = this.lore(action.slot);
                if (!item) return;
                const twins = this.twins(item);
                const gone: Withdrawal = { rule: "L-11", because: index, how: "deleted" };
                if (this.versioned(item)) {
                    item.at[this.character.at] = null;
                    item.deletedAt = { ...item.deletedAt, [this.character.at]: gone };
                } else {
                    this.revokeAll(item, gone);
                    item.deleted = gone;
                }
                this.withdrawLore(item, gone);
                for (const twin of twins) {
                    this.markGap(twin.item, "G9");
                    this.maybeRevoke(twin.item, index);
                }
                return;
            }
            case "loreRecreate":
            case "loreTwin": {
                const like = this.lore(action.like);
                if (!like) return;
                const sameId = action.type === "loreTwin" && action.sameId;
                const item: LoreItem = {
                    kind: "lore",
                    item: action.slot,
                    home: like.home,
                    id: action.type === "loreRecreate" ? action.id : sameId ? like.id : `twin of ${action.slot}`,
                    comment: like.comment,
                    renamed: false,
                    keyword: like.keyword,
                    texts: [{ text: action.text, marker: action.marker }],
                    at: this.versioned(like) ? { A: null, B: null, [this.character.at]: 0 } : { A: 0, B: 0 },
                    touch: { rule: action.type === "loreTwin" ? "L-17" : "L-24", because: index },
                    created: index,
                };
                this.items.set(action.slot, item);
                this.register(item);
                if (sameId) {
                    this.markGap(like.item, "G9");
                    this.maybeRevoke(like.item, index);
                }
                return;
            }
            case "loreOff": {
                const item = this.lore(action.slot);
                if (!item) return;
                item.off = { rule: "L-12", because: index, how: "off" };
                this.withdrawLore(item, item.off);
                return;
            }
            case "loreOn": {
                const item = this.lore(action.slot);
                if (!item) return;
                item.off = undefined;
                this.restoreLore([item], index);
                return;
            }
            case "moduleOff":
            case "moduleRemove":
                this.module = { rule: "L-14", because: index, how: "module" };
                for (const item of this.loreItems()) {
                    if (item.home === "module") this.touchTargets(item, "L-22", index);
                }
                return;
            case "moduleOn":
                this.module = null;
                this.restoreLore(
                    this.loreItems().filter((item) => item.home === "module"),
                    index,
                );
                return;
            case "versionSwitch": {
                if (action.to === this.character.at) return;
                const from = this.character.at;
                this.character = { at: action.to, because: index };
                for (const item of this.loreItems()) {
                    if (item.at.A === item.at.B) continue;
                    item.touch = { rule: "L-15", because: index };
                    this.markGap(item.item, item.at[from] === null ? "G10" : "G19");
                    this.register(item);
                }
                return;
            }
            case "recordAdd":
                this.addRecord(action.page, action.record, index);
                return;
            case "recordEdit": {
                const item = this.items.get(action.item);
                if (!item) return;
                item.texts.push({ text: action.text, marker: action.marker });
                item.touch = { rule: "M-03", because: index };
                this.register(item);
                return;
            }
            case "recordDelete": {
                const item = this.items.get(action.item);
                if (!item) return;
                item.deleted = { rule: "M-09", because: index, how: "deleted" };
                this.revokeAll(item, item.deleted);
                this.taint([item], { rule: "Q-18", because: index });
                return;
            }
            case "factHide":
            case "factShow": {
                const item = this.items.get(action.item);
                if (item?.kind !== "memory") return;
                item.hidden = action.type === "factHide" ? { rule: "M-06", because: index, how: "hidden" } : undefined;
                item.touch = { rule: "M-07", because: index };
                return;
            }
            case "pageMode":
            case "pageTrash":
            case "pageRestore": {
                const page = this.pages.get(action.page);
                if (!page) return;
                const never = action.type === "pageMode" && action.mode === "never";
                if (action.type === "pageMode") {
                    page.never = never ? { rule: "M-13", because: index, how: "never" } : undefined;
                } else {
                    page.trash =
                        action.type === "pageTrash" ? { rule: "M-14", because: index, how: "trash" } : undefined;
                }
                const own = this.memoryOf(action.page);
                const naming = [...this.items.values()].filter(
                    (item): item is MemoryItem => item.kind === "memory" && item.to === action.page,
                );
                if (never) this.taint(own, { rule: "Q-18", because: index });
                for (const item of [...own, ...naming]) {
                    item.touch = { rule: "M-07", because: index };
                    if (!page.never && !page.trash) this.markGap(item.item, "G10");
                }
                return;
            }
            case "pageRename": {
                const page = this.pages.get(action.page);
                if (!page || page.title === action.title) return;
                page.title = action.title;
                if (!page.titles.includes(action.title)) page.titles.push(action.title);
                page.renamed = index;
                for (const connection of Object.values(this.connections)) connection.renamed = true;
                for (const item of this.items.values()) {
                    if (item.kind !== "memory" || item.to !== action.page || item.deleted) continue;
                    item.touch = { rule: "M-15", because: index };
                    this.register(item);
                }
                return;
            }
            case "chatTrash":
                this.endRegistration("Q-18", index);
                this.loseSections(index);
                return;
            case "characterTrash":
                this.endRegistration("Q-18", index);
                for (const connection of Object.values(this.connections)) {
                    if (connection.previous) connection.maybeLost = index;
                }
                for (const item of this.items.keys()) this.markGap(item, "G2");
                return;
            case "chatRestore":
            case "characterRestore":
                return;
            case "setVar":
                if (this.vars[action.name] === action.value) return;
                this.vars[action.name] = action.value;
                for (const item of this.loreItems()) {
                    const textIndex = this.textIndex(item);
                    if (item.deleted || textIndex === null || this.readBy(item, textIndex) !== action.name) continue;
                    item.touch = { rule: "L-07", because: index };
                    this.register(item);
                }
                return;
            case "connection":
                if (action.to === this.connection) return;
                this.connection = action.to;
                this.endRegistration("Q-20", index);
                if (!this.connections[action.to].previous) this.connections[action.to].lost = index;
                for (const connection of Object.values(this.connections)) {
                    if (connection.compact) connection.compact.sure = false;
                }
                return;
            case "warming":
                this.warming = { on: action.on, because: index };
                if (!action.on) this.endRegistration("Q-20", index);
                return;
            case "credential": {
                const old = this.credential;
                this.endRegistration("Q-20", index);
                if (old) this.credentialVersion(old).revoked = { rule: "Q-20", because: index, how: "credential" };
                this.credential = action.op === "replace" ? action.value : undefined;
                if (action.op === "replace") this.credentialVersion(action.value).revoked = undefined;
                return;
            }
            case "compact":
                this.connections[this.connection].compact = { when: action.when, because: index, sure: true };
                return;
            case "restart":
                this.loseSections(index);
                return;
            case "seedEvent": {
                const item: MemoryItem = {
                    kind: "memory",
                    item: action.item,
                    page: null,
                    part: "event",
                    source: action.sourceAction,
                    texts: [{ text: action.text, marker: action.marker }],
                    touch: { rule: "M-16", because: index },
                    created: index,
                };
                this.items.set(action.item, item);
                this.register(item);
                return;
            }
        }
    }

    private memoryOf(page: PageSlot): MemoryItem[] {
        return [...this.items.values()].filter(
            (item): item is MemoryItem => item.kind === "memory" && item.page === page,
        );
    }

    private revokeAll(item: Item, gone: Withdrawal) {
        for (const version of this.registry.get(item.item) ?? []) version.revoked ??= gone;
    }

    private maybeRevoke(item: ItemId, because: number) {
        for (const connection of Object.values(this.connections)) {
            if (connection.held.has(item)) connection.maybeRevoked = because;
        }
    }

    private withdrawLore(item: LoreItem, gone: Withdrawal) {
        const target = item.injectInto && this.lore(item.injectInto);
        this.touchTargets(item, "L-22", gone.because);
        this.taint([item], { rule: "Q-18", because: gone.because });
        // The target's versions that held this text; they name the source, so only those are ever looked at.
        if (target) this.taint([target], { rule: "Q-18", because: gone.because });
    }

    private restoreLore(items: LoreItem[], because: number) {
        for (const item of items) {
            item.touch = { rule: "L-24", because };
            this.markGap(item.item, "G10");
            this.touchTargets(item, "L-24", because);
            if (item.injectInto) this.markGap(item.injectInto, "G10");
        }
    }

    private credentialVersion(value: string): Version {
        const versions = this.registry.get("KEY") ?? [];
        this.registry.set("KEY", versions);
        let version = versions.find((one) => one.marker === value);
        if (!version) {
            version = {
                item: "KEY",
                version: versions.length + 1,
                owner: "credential",
                marker: value,
                text: value,
                needles: [value],
                key: value,
                textIndex: versions.length,
                sources: [],
                value: "",
                body: value,
            };
            versions.push(version);
        }
        return version;
    }

    /** A quiet wait long enough: the registered send must have been warmed (the control of R6). */
    private demandWarm(at: number) {
        const registered = this.registration;
        if (!registered || registered.ended || !registered.quiet || !registered.sure || registered.demanded) return;
        if (at - registered.at < WARM_WITHIN_MS) return;
        registered.demanded = true;
        this.required.push({ afterAction: registered.action, kind: "warm", rule: "Q-16", withinMs: WARM_WITHIN_MS });
    }

    // -- One request ------------------------------------------------------------------------------------------

    /** The keywords of the newest message the request's activation reads (format sheet W-2). */
    private scanned(record: RequestRecord): LoreSlot[] {
        const action = this.trace.sequence.actions[record.action];
        // A retry and a tool follow-up repeat the prompt of the request before them.
        if ((record.kind === "retry" || record.kind === "toolFollowUp") && this.scan.action === record.action) {
            return this.scan.keywords;
        }
        let keywords: LoreSlot[] = [];
        if (record.kind === "reroll" || record.fresh) keywords = this.keywords;
        else if (record.kind === "send" || record.kind === "retry" || record.kind === "toolFollowUp") {
            keywords = action?.type === "send" ? action.keywords : this.keywords;
        }
        this.scan = { action: record.action, keywords };
        return keywords;
    }

    private views(slots: LoreSlot[]): Map<ItemId, View> {
        const words = new Set(slots.map((slot) => this.lore(slot)?.keyword));
        const matches = (item: LoreItem) => item.keyword === null || words.has(item.keyword);
        const views = new Map<ItemId, View>();
        for (const item of this.items.values()) {
            const withdrawn = this.withdrawal(item);
            const view: View = { item, withdrawn, undecided: null, front: false, active: false, current: null };
            views.set(item.item, view);
            if (item.kind === "lore") {
                view.front = item.keyword === null;
                if (withdrawn) continue;
                const sources = this.loreItems().filter(
                    (source) => source.injectInto === item.item && !this.withdrawal(source),
                );
                if (sources.length > 0) {
                    const double = this.loreItems().find(
                        (other) => other !== item && !this.withdrawal(other) && other.comment === item.comment,
                    );
                    if (item.renamed) view.undecided = { gap: "G5", because: item.touch.because };
                    else if (double) view.undecided = { gap: "G18", because: double.created };
                }
                view.active = !view.undecided && matches(item);
                view.current = this.register(
                    item,
                    sources
                        .filter(matches)
                        .map((source) => `${source.item}#${this.textIndex(source)}`)
                        .sort(),
                );
                continue;
            }
            view.front = item.part === "identity" || item.part === "note";
            if (withdrawn) continue;
            view.current = this.register(item);
            const other = item.to ? this.pages.get(item.to)?.trash : undefined;
            if (other) view.undecided = { gap: "G22", because: other.because };
            view.active = !view.undecided && item.part !== "event";
        }
        return views;
    }

    /** An entry whose text goes into another entry: it is never an item of its own. */
    private isSource(item: Item): boolean {
        return item.kind === "lore" && item.injectInto !== undefined;
    }

    /** What the section has to be told, were it continued. */
    private transitions(connection: Connection, views: Map<ItemId, View>): Map<ItemId, Transition> {
        const out = new Map<ItemId, Transition>();
        for (const [id, view] of views) {
            if (view.front || view.withdrawn || view.undecided || this.isSource(view.item)) continue;
            const held = connection.held.get(id);
            if (view.active) {
                if (held?.shown === view.current) continue;
                let rule = view.item.touch.rule;
                if (held && view.item.kind === "lore") {
                    if (held.shown === null) rule = "L-08";
                    else if (held.versions.has(view.current!)) rule = "L-27";
                    else if (
                        held.shown.textIndex === view.current!.textIndex &&
                        held.shown.value === view.current!.value
                    ) {
                        if (rule !== "L-22" && rule !== "L-23") rule = "L-21";
                    }
                }
                out.set(id, { to: view.current, first: !held, rule });
                continue;
            }
            const { item } = view;
            if (item.kind !== "lore" || !held?.shown || this.versionWithdrawal(held.shown)) continue;
            const { shown } = held;
            const textIndex = this.textIndex(item);
            if (shown.textIndex !== textIndex) {
                out.set(id, { to: null, first: false, rule: "L-08" });
            } else if (
                shown.sources.some((ref) => {
                    const [slot, index] = ref.split("#");
                    return this.textIndex(this.items.get(slot)!) !== Number(index);
                })
            ) {
                out.set(id, { to: null, first: false, rule: "L-23" });
            } else if (this.readBy(item, textIndex) && shown.value !== (this.vars[item.reads!] ?? "")) {
                out.set(id, { to: this.register(item, shown.sources, textIndex), first: false, rule: "L-25" });
            }
        }
        return out;
    }

    expect(record: RequestRecord): { expectation: Expectation; facts: RequestFacts } {
        this.foldTo(record.action);
        if (record.fresh) this.loseSections(record.action);
        const connection = this.connections[record.connection];
        const parsed = parseSection(sectionEntries(record));
        const expectation: Expectation = {
            seq: record.seq,
            request: { verdict: "allowed" },
            must: [],
            may: [],
            mustNot: [],
            noRule: [],
            reading: [],
            requiredText: [],
            causes: [],
        };
        const facts: RequestFacts = {
            previous: connection.previous,
            parsed,
            previousParsed: connection.parsed,
            newBase: !connection.previous || !continuesSection(connection.parsed!, parsed),
            active: new Set(),
        };
        this.expectCredential(expectation);
        if (record.kind === "warm") this.expectWarm(expectation);
        else if (record.kind === "memoryWriter" || record.kind === "translation") this.expectWithdrawn(expectation);
        else if (record.kind === "ooc" || record.kind === "oocPreview") {
            this.expectOoc(record, expectation, facts);
            if (record.kind === "ooc" && record.sent) this.disturbRegistration();
        } else this.expectRound(record, connection, expectation, facts);
        return { expectation, facts };
    }

    /** An OOC answer may or may not take the registration (G25), so nothing is demanded of it any more. */
    private disturbRegistration() {
        if (this.registration) this.registration.quiet = false;
    }

    private expectCredential(out: Expectation) {
        for (const version of this.registry.get("KEY") ?? []) {
            if (version.revoked) {
                out.mustNot.push({ version, rule: version.revoked.rule, because: version.revoked.because });
            }
        }
    }

    private expectWithdrawn(out: Expectation) {
        for (const item of this.items.values()) {
            for (const version of this.registry.get(item.item) ?? []) {
                const gone = this.versionWithdrawal(version) ?? this.withdrawal(item);
                if (gone) out.mustNot.push({ version, rule: gone.rule, because: gone.because });
            }
        }
    }

    // -- Send, reroll, Continue, retry, tool follow-up, preview -----------------------------------------------

    private expectRound(record: RequestRecord, connection: Connection, out: Expectation, facts: RequestFacts) {
        const views = this.views(this.scanned(record));
        if (connection.previous && this.lastCommitted !== record.connection) {
            for (const held of connection.held.values()) {
                for (const version of held.versions) {
                    if (version !== held.shown && !held.gaps.has(version)) held.gaps.set(version, "G14");
                }
            }
        }
        const transitions = this.transitions(connection, views);
        for (const [id, view] of views) this.classify(record, connection, view, transitions.get(id), out, facts);
        this.expectTitles(views, out, facts);
        const front = this.frontOf(views);
        const memory = [...views.values()].some((view) => view.item.kind === "memory" && view.active);
        if (memory) out.requiredText.push({ text: PRECEDENCE_SENTENCE, times: 1, rule: "M-30" });
        out.causes = this.causes(record, connection, views, transitions, front, out, facts);
        facts.active = new Set([...views].filter(([, view]) => view.active && !view.front).map(([id]) => id));
        if (record.sent) this.registerWarm(record);
        if (record.sent && ROUNDS.has(record.kind)) {
            for (const [item, view] of views) {
                if (view.active) this.activations.push({ turn: this.turn, item, version: view.current! });
            }
        }
        if (this.commits(record)) this.commit(record, connection, views, transitions, front, facts);
    }

    private classify(
        record: RequestRecord,
        connection: Connection,
        view: View,
        change: Transition | undefined,
        out: Expectation,
        facts: RequestFacts,
    ) {
        const { item, current } = view;
        const lore = item.kind === "lore";
        const held = facts.newBase ? undefined : connection.held.get(item.item);
        const touched = item.touch.because;
        // A keyword entry nobody touched is on or off because of this request's message.
        const because = touched >= 0 || !lore || view.front ? touched : record.action;
        for (const version of this.registry.get(item.item) ?? []) {
            const gone = this.versionWithdrawal(version) ?? view.withdrawn;
            const claim = (rule: RuleId, at = because): Claim => ({ version, rule, because: at });
            if (gone) out.mustNot.push(claim(this.isSource(item) ? "L-22" : gone.rule, gone.because));
            else if (view.undecided) out.noRule.push({ version, ...view.undecided });
            else if (this.isSource(item)) out.may.push({ ...claim("L-21"), ends: "withdrawal" });
            else if (item.kind === "memory" && item.part === "event") {
                out.may.push({ ...claim("M-16"), ends: "withdrawal" });
            } else if (view.active && version === current) {
                const rule = view.front && lore ? "L-02" : (change?.rule ?? item.touch.rule);
                out.must.push({ ...claim(rule), place: view.front ? "front" : "section" });
            } else if (view.front) out.mustNot.push(claim(lore ? "L-02" : "M-01"));
            else if (held && change?.to === version) out.must.push({ ...claim(change.rule), place: "section" });
            else if (!held?.versions.has(version)) {
                const waiting = lore && !view.active && version === current && item.touch.rule === "L-07";
                out.mustNot.push(claim(lore ? (waiting ? "L-08" : "L-24") : "M-01"));
            } else if (held.gaps.has(version)) out.noRule.push({ version, gap: held.gaps.get(version)!, because });
            else if (change?.rule === "L-25") out.noRule.push({ version, gap: "G11", because });
            else {
                const off = lore && !view.active && !change;
                const old = change?.rule ?? (lore ? "L-07" : "M-03");
                out.may.push({ ...claim(off ? "L-05" : old, off ? record.action : because), ends: "newBase" });
            }
        }
        if (view.front || view.withdrawn || view.undecided || this.isSource(item)) return;
        if (item.kind === "memory" && item.part === "event") return;
        const rule = change?.rule ?? item.touch.rule;
        if (view.active) out.reading.push({ item: item.item, allow: [current!], rule });
        else if (held) {
            if (change) out.reading.push({ item: item.item, allow: [change.to ?? "absent"], rule });
            else if (held.shown) out.reading.push({ item: item.item, allow: [held.shown, "absent"], rule: "L-05" });
            else out.reading.push({ item: item.item, allow: ["absent"], rule: "L-08" });
        }
    }

    /** A renamed page's title in the section's item names: only a new base has to take the new one (M-15, G23). */
    private expectTitles(views: Map<ItemId, View>, out: Expectation, facts: RequestFacts) {
        for (const page of this.pages.values()) {
            if (page.renamed === undefined || this.pageWithdrawal(page.slot)) continue;
            const shows = [...views.values()].some(
                (view) => view.item.kind === "memory" && view.item.page === page.slot && view.active && !view.front,
            );
            const item = `${page.slot}.title`;
            page.titles.forEach((title, index) => {
                const other = [...this.pages.values()].some((one) => one !== page && one.titles.includes(title));
                if (other) return;
                const versions = this.registry.get(item) ?? [];
                this.registry.set(item, versions);
                versions[index] ??= {
                    item,
                    version: index + 1,
                    owner: "memory",
                    marker: title,
                    text: title,
                    needles: [`[${title}: `],
                    inNames: true,
                    key: title,
                    textIndex: index,
                    sources: [],
                    value: "",
                    body: title,
                };
                const claim: Claim = { version: versions[index], rule: "M-15", because: page.renamed! };
                if (title === page.title) {
                    if (shows && facts.newBase) out.must.push(claim);
                    else out.may.push({ ...claim, ends: "withdrawal" });
                } else if (facts.newBase) out.mustNot.push(claim);
                else out.noRule.push({ version: versions[index], gap: "G23", because: page.renamed! });
            });
        }
    }

    private frontOf(views: Map<ItemId, View>): Connection["front"] {
        const front: Connection["front"] = new Map();
        for (const [id, view] of views) {
            if (view.front && view.active && !this.isSource(view.item)) {
                front.set(id, { version: view.current!, because: view.item.touch.because });
            }
        }
        return front;
    }

    private causes(
        record: RequestRecord,
        connection: Connection,
        views: Map<ItemId, View>,
        transitions: Map<ItemId, Transition>,
        front: Connection["front"],
        out: Expectation,
        facts: RequestFacts,
    ): Cause[] {
        const causes: Cause[] = [];
        const add = (reason: Cause["reason"], rule: RuleId, because: number, sure = true) => {
            const known = causes.find((cause) => cause.reason === reason);
            if (!known) causes.push({ reason, force: sure ? "mandatory" : "possible", rule, because });
            else if (sure && known.force === "possible") Object.assign(known, { force: "mandatory", because });
        };
        const { previous } = connection;
        if (!previous) {
            add("initial", "R-01", connection.lost);
            return causes;
        }
        if (connection.maybeLost !== null) add("initial", "R-01", connection.maybeLost, false);

        // Text that may not be sent any more.
        for (const [id, held] of connection.held) {
            const view = views.get(id);
            for (const version of held.versions) {
                const gone = this.versionWithdrawal(version) ?? view?.withdrawn;
                if (gone) add("revoked", "R-05", gone.because);
            }
            if (view?.undecided) add("revoked", "R-05", view.undecided.because, false);
        }
        if (connection.maybeRevoked !== null) add("revoked", "R-05", connection.maybeRevoked, false);

        // The lore budget, counted by hand: active entries and every other version still transmitted, once each.
        const counted = new Set<Version>();
        for (const view of views.values()) {
            if (view.item.kind === "lore" && view.active && !this.isSource(view.item)) counted.add(view.current!);
        }
        for (const [id, held] of connection.held) {
            if (this.items.get(id)?.kind === "lore") for (const version of held.versions) counted.add(version);
        }
        for (const change of transitions.values()) if (change.to?.owner === "lore") counted.add(change.to);
        const loreTokens = [...counted].reduce((sum, version) => sum + version.text.length - version.sources.length, 0);
        if (loreTokens > this.limits.loreBudget) add("budget", "R-07", record.action);

        // A new base that would say exactly what the section says is not composed: nothing to update or drop.
        const keptOff = [...connection.held].some(
            ([id, held]) => held.shown && !views.get(id)?.active && !views.get(id)?.undecided,
        );
        const settled = facts.previousParsed!.updates.length === 0 && transitions.size === 0 && !keptOff;
        const differs = !settled;

        const moved = [...new Set([...connection.front.keys(), ...front.keys()])].filter(
            (id) => connection.front.get(id)?.version !== front.get(id)?.version,
        );
        for (const id of moved) {
            const item = this.items.get(id)!;
            add("prefixChanged", "R-09", this.withdrawal(item)?.because ?? item.touch.because, differs);
        }
        for (const view of views.values()) {
            if (view.front && view.undecided) add("prefixChanged", "R-09", view.undecided.because, false);
        }
        for (const page of this.pages.values()) {
            const inFront = this.memoryOf(page.slot).some((item) => front.has(item.item));
            if (page.renamed !== undefined && connection.renamed && inFront) {
                add("prefixChanged", "R-09", page.renamed, false);
            }
        }
        // The one known way to `unreproducible`: memory in front came or went while the section holds memory.
        const memoryIn = (ids: Iterable<ItemId>) => [...ids].some((id) => this.items.get(id)?.kind === "memory");
        if (memoryIn(connection.front.keys()) !== memoryIn(front.keys()) && memoryIn(connection.held.keys())) {
            const id = moved.find((one) => memoryIn([one]))!;
            const item = this.items.get(id)!;
            const because = this.withdrawal(item)?.because ?? item.touch.because;
            add("unreproducible", "R-03", because, false);
            const version = (front.get(id) ?? connection.front.get(id))!.version;
            out.noRule.push({ version, gap: "G17", because });
        }

        // A person's compaction and the assumed end of the cache.
        const { policy, assumedCacheMinutes } = this.trace.sequence.world;
        const lifetime = assumedCacheMinutes * 60_000;
        const elapsed = record.at - previous.at;
        const { compact } = connection;
        if (compact && (compact.when === "now" || (lifetime > 0 && elapsed >= lifetime))) {
            const sure = compact.sure && (compact.when === "now" || elapsed > lifetime);
            add("compact", "R-10", compact.because, sure && differs);
        }
        if (policy.onCacheExpiry && lifetime > 0 && elapsed >= lifetime) {
            add("expired", "R-15", this.waited, elapsed > lifetime && differs);
        }

        // The policy's limits: exact when the section was continued, predicted when it was not.
        const usage = facts.newBase
            ? this.predict(connection, transitions, front)
            : { ...measureSection(facts.parsed), exact: true };
        if (usage.patches === 0) return causes;
        const reached = (reason: Cause["reason"], rule: RuleId, value: number, limit: number | null, slack: number) => {
            if (limit === null || value < limit - (usage.exact ? 0 : slack)) return;
            add(reason, rule, record.action, usage.exact || value >= limit + slack);
        };
        reached("patchCount", "R-12", usage.patches, policy.patchCount, 0);
        reached("itemChanges", "R-13", usage.itemChanges, policy.itemChanges, 0);
        const percent = (100 * usage.staleTokens) / (usage.baseTokens + usage.patchTokens);
        const distinct = (100 * usage.staleDistinctTokens) / (usage.baseTokens + usage.patchTokens);
        // Where a text came back, the sheet does not say whether both copies count: only a limit both readings
        // reach is due.
        const agreed =
            policy.stalePercent === null || percent >= policy.stalePercent === distinct >= policy.stalePercent;
        if (agreed) reached("stalePercent", "R-14", percent, policy.stalePercent, 2);
        else add("stalePercent", "R-14", record.action, false);
        reached("patchTokens", "R-14", usage.patchTokens, policy.patchTokens, 40);
        return causes;
    }

    /** The section's figures had it been continued with one more update. */
    private predict(
        connection: Connection,
        transitions: Map<ItemId, Transition>,
        front: Connection["front"],
    ): SectionFigures & { exact: boolean } {
        const usage = { ...measureSection(connection.parsed!), exact: false };
        if (transitions.size === 0) return usage;
        const names = readItems(connection.parsed!, this.registry);
        const blocks: string[] = [];
        for (const [id, change] of transitions) {
            const held = connection.held.get(id);
            if (held && !change.first) {
                usage.itemChanges = Math.max(usage.itemChanges, held.changes + 1);
                usage.staleTokens += held.shown?.body.length ?? 0;
                usage.staleDistinctTokens += held.shown?.body.length ?? 0;
            }
            const name = names.get(id)?.[0]?.name ?? this.nameOf(id);
            blocks.push(change.to ? `Updated: [${name}]\n${change.to.body}` : `Removed: [${name}]`);
        }
        usage.patches += 1;
        let text = `<Update ${usage.patches}>\n${blocks.join("\n\n")}\n</Update ${usage.patches}>`;
        const isMemory = (id: ItemId) => this.items.get(id)?.kind === "memory";
        const firstMemory = ![...connection.held.keys(), ...front.keys()].some(isMemory);
        if (firstMemory && [...transitions.keys()].some(isMemory)) text = `${PRECEDENCE_SENTENCE}\n\n${text}`;
        if (usage.patches === 1) text = `${GUIDANCE_SENTENCE}\n\n${text}`;
        usage.patchTokens += text.length;
        return usage;
    }

    /** The name the format sheet gives an item, without its number among equals. */
    private nameOf(id: ItemId): string {
        const item = this.items.get(id)!;
        if (item.kind === "lore") return "Lore (2)";
        const title = item.page ? this.pages.get(item.page)!.title : "";
        switch (item.part) {
            case "goal":
                return `${title}: goals: ${item.label}`;
            case "condition":
                return `${title}: condition: ${item.label}`;
            case "relationship":
                return `${title}: relationship with ${this.pages.get(item.to!)?.title}`;
            default:
                return `${title}: ${item.part}`;
        }
    }

    // -- What a request leaves behind -------------------------------------------------------------------------

    private commits(record: RequestRecord): boolean {
        if (!record.sent || PREPARED_ONLY.has(record.kind)) return false;
        if (record.report) return true;
        const next = this.trace.requests.find(
            (other) =>
                other.seq > record.seq && other.action === record.action && ROUNDS.has(other.kind) && !other.fresh,
        );
        // An automatic Continue is planned from what the round before it committed (Q-10).
        if (next?.kind === "autoContinue") return true;
        // The report is absent when a request has no section (format sheet). A send that succeeded without one drops
        // the stored section (R-01); the attempts before the last request of an action are not known to have.
        const applied = this.trace.outcomes.find((one) => one.index === record.action)?.result === "applied";
        return record.section === null && !next && applied;
    }

    private commit(
        record: RequestRecord,
        connection: Connection,
        views: Map<ItemId, View>,
        transitions: Map<ItemId, Transition>,
        front: Connection["front"],
        facts: RequestFacts,
    ) {
        this.lastCommitted = record.connection;
        // A successful send settles the compaction it was due for, whether or not a new base came of it (Q-14).
        const { compact, previous } = connection;
        if (compact?.when === "expiry" && previous) {
            const over = record.at - previous.at - this.trace.sequence.world.assumedCacheMinutes * 60_000;
            if (facts.newBase || over > 0) connection.compact = null;
            else if (over === 0) compact.sure = false;
        }
        if (!record.section) {
            if (!connection.previous) return;
            this.connections[record.connection] = freshConnection(record.action);
            return;
        }
        if (facts.newBase) {
            const found = requestPieces(record);
            connection.held = new Map();
            for (const [id, view] of views) {
                if (view.front || this.isSource(view.item)) continue;
                // Where no rule says whether the item is sent, what was sent decides what is held.
                const undecided = view.undecided || (view.item.kind === "memory" && view.item.part === "event");
                const shown = view.active
                    ? view.current
                    : undecided
                      ? this.registry.get(id)?.find((one) => holdsVersion(found, one, this.registry, "section"))
                      : undefined;
                if (shown) connection.held.set(id, { versions: new Set([shown]), shown, changes: 0, gaps: new Map() });
            }
            connection.renamed = false;
            connection.maybeRevoked = null;
        } else {
            for (const [id, change] of transitions) {
                const held = connection.held.get(id) ?? {
                    versions: new Set(),
                    shown: null,
                    changes: -1,
                    gaps: new Map(),
                };
                connection.held.set(id, held);
                held.shown = change.to;
                held.changes += 1;
                if (change.to) {
                    held.versions.add(change.to);
                    held.gaps.delete(change.to);
                }
            }
        }
        if (connection.compact?.when === "now") connection.compact = null;
        connection.maybeLost = null;
        connection.front = front;
        connection.previous = record;
        connection.parsed = facts.parsed;
    }

    // -- Cache warm requests ----------------------------------------------------------------------------------

    private registerWarm(record: RequestRecord) {
        if (this.trace.sequence.world.format !== "claude" || !this.warming.on) return;
        // A warm request reads the cache up to the last marker (Q-17). A request without one writes no cache, and an
        // answer without cache use leaves the registration before it in place (the sheet's note below Q-22).
        if (!JSON.stringify(record.body).includes('"cache_control"')) return;
        const action = this.trace.sequence.actions[record.action];
        const applied = this.trace.outcomes.find((one) => one.index === record.action)?.result === "applied";
        this.registration = {
            seq: record.seq,
            action: record.action,
            at: record.at,
            ended: null,
            tainted: new Map(),
            quiet: true,
            sure:
                applied &&
                !record.fresh &&
                (action?.type === "reroll" || (action?.type === "send" && action.reply === "ok")),
            demanded: false,
            warms: 0,
        };
    }

    private expectWarm(out: Expectation) {
        const registered = this.registration;
        const forbid = (rule: RuleId, because: number) => {
            out.request = { verdict: "forbidden", rule, because };
        };
        if (!registered) forbid(this.warming.on ? "Q-16" : "Q-20", this.warming.because);
        else {
            registered.warms += 1;
            if (registered.ended) forbid(registered.ended.rule, registered.ended.because);
            else if (registered.warms > 5) forbid("Q-16", registered.action);
        }
        const sentAt = registered?.action ?? -1;
        for (const item of this.items.values()) {
            const tainted = registered?.tainted.get(item.item);
            const present = this.withdrawal(item) ? null : this.textIndex(item);
            for (const version of this.registry.get(item.item) ?? []) {
                const gone = this.versionWithdrawal(version) ?? this.withdrawal(item);
                const claim: Claim = { version, rule: "Q-17", because: sentAt };
                if (gone) {
                    const { because } = gone;
                    if (gone.how === "deleted" || gone.how === "off" || gone.how === "never") {
                        // The private page is the other one: whether its name alone counts is not decided.
                        const named =
                            gone.how === "never" &&
                            item.kind === "memory" &&
                            item.page !== null &&
                            !this.pages.get(item.page)?.never;
                        if (named) out.noRule.push({ version, gap: "G22", because });
                        else out.mustNot.push({ version, rule: "Q-18", because });
                    } else {
                        const gap: GapId =
                            gone.how === "module"
                                ? "G8"
                                : gone.how === "version"
                                  ? "G19"
                                  : gone.how === "rekeyed"
                                    ? "G13"
                                    : "G22";
                        out.noRule.push({ version, gap, because });
                    }
                } else if (tainted && (item.kind !== "lore" || !this.isTarget(item) || version.sources.length > 0)) {
                    out.mustNot.push({ version, ...tainted });
                } else if (item.touch.because > sentAt && version.textIndex !== present) {
                    out.noRule.push({ version, gap: "G13", because: item.touch.because });
                } else if (item.kind === "lore" && item.keyword !== null) {
                    out.may.push({ ...claim, rule: "Q-19", ends: "withdrawal" });
                } else out.may.push({ ...claim, ends: "withdrawal" });
            }
        }
    }

    private isTarget(item: LoreItem): boolean {
        return this.loreItems().some((source) => source.injectInto === item.item);
    }

    // -- Questions about a past span --------------------------------------------------------------------------

    private expectOoc(record: RequestRecord, out: Expectation, facts: RequestFacts) {
        const anchor = record.anchor ?? this.turn;
        const connection = this.connections[record.connection];
        // The question holds no keyword; what was active is read from the exchanges up to the anchor.
        const views = this.views([]);
        let memory = false;
        for (const [id, view] of views) {
            const { item, current } = view;
            const touched = item.touch.because;
            const held = facts.newBase ? undefined : connection.held.get(id);
            const event = item.kind === "memory" && item.part === "event";
            const direct = !event && (item.kind === "memory" || view.front) && !this.isSource(item);
            for (const version of this.registry.get(id) ?? []) {
                const gone = this.versionWithdrawal(version) ?? view.withdrawn;
                const claim = (rule: RuleId, because = record.action): Claim => ({ version, rule, because });
                if (gone) out.mustNot.push(claim(gone.rule, gone.because));
                else if (view.undecided) out.noRule.push({ version, ...view.undecided });
                else if (event) {
                    if (item.source! > anchor) out.mustNot.push(claim("Q-05"));
                    else out.may.push({ ...claim("Q-05"), ends: "withdrawal" });
                } else if (this.isSource(item)) out.may.push({ ...claim("Q-04"), ends: "withdrawal" });
                else if (direct) {
                    // What a person set directly applies in its latest version; what they added after the
                    // anchor is allowed there, not demanded.
                    if (version === current) {
                        if (item.created > anchor) out.may.push({ ...claim("Q-06", item.created), ends: "withdrawal" });
                        else {
                            out.must.push({ ...claim("Q-06", touched), place: view.front ? "front" : "section" });
                            if (item.kind === "memory") memory = true;
                        }
                    } else if (view.front) out.mustNot.push(claim("Q-06", touched));
                    else if (!held?.versions.has(version)) out.mustNot.push(claim("M-01", touched));
                    else if (held.gaps.has(version)) {
                        out.noRule.push({ version, gap: held.gaps.get(version)!, because: touched });
                    } else out.may.push({ ...claim("M-03", touched), ends: "newBase" });
                } else {
                    const before = this.activations.filter((one) => one.item === id && one.turn <= anchor);
                    if (before.some((one) => one.version === version)) {
                        out.may.push({ ...claim("Q-04"), ends: "newBase" });
                    } else if (before.length > 0 && version === current) {
                        out.noRule.push({ version, gap: "G24", because: touched });
                    } else out.mustNot.push(claim("Q-04"));
                }
            }
            if (direct && !view.front && !view.withdrawn && !view.undecided) {
                const allow = item.created > anchor ? [current!, "absent" as const] : [current!];
                out.reading.push({ item: id, allow, rule: "Q-06" });
            }
        }
        if (memory) out.requiredText.push({ text: PRECEDENCE_SENTENCE, times: 1, rule: "M-30" });
    }
}

/** What the rules and the action list make every request of the trace hold, and which requests have to exist. */
export function expectTrace(trace: Trace, limits: Limits = FIXED_WORLD_LIMITS): ModelResult {
    const model = new Model(trace, limits);
    const expected = [...trace.requests].sort((a, b) => a.seq - b.seq).map((record) => model.expect(record));
    model.foldTo(trace.sequence.actions.length - 1);
    return {
        expectations: expected.map((one) => one.expectation),
        facts: expected.map((one) => one.facts),
        required: model.required,
        registry: model.registry,
    };
}
