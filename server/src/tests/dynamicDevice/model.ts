// The reference model: folds the action list into the state of every item and says, for each recorded request, what
// it must hold, may hold and must not hold, and why its section may be composed anew. Everything comes from the rule
// sheet, the format sheet and the actions; from the recording it takes only facts the reader supplies (whether the
// section extends the previous committed one, that section's own figures, when requests were made).
//
// Words used here: an item is *held* by a connection when the section last committed there carries it; a version is
// *shown* when it is the item's latest one there; `null` shown means the item was marked removed.

import {
    continuesSection,
    editedTag,
    extendsSection,
    GUIDANCE_SENTENCE,
    holdsVersion,
    isMarked,
    measureSection,
    messageTag,
    type ModelVersion,
    type ParsedSection,
    parseSection,
    PRECEDENCE_SENTENCE,
    questionTag,
    versionOf,
    readItems,
    type Registry,
    requestPieces,
    sectionEntries,
    type SectionFigures,
    warmedEntries,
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
/** Warm requests of one registration are at least this far apart (Q-16: every 4.5 minutes), and at most five. */
const WARM_SPACING_MS = 270_000;
const WARM_CALLS_MAX = 5;

/** What the checks need beside an `Expectation`. */
export type RequestFacts = {
    /** The last request of the connection whose section was committed. */
    previous: RequestRecord | null;
    parsed: ParsedSection;
    previousParsed: ParsedSection | null;
    newBase: boolean;
    /** Section items that are active on this request: what else the section reads as current is kept while off. */
    active: ReadonlySet<ItemId>;
    /** What an update of a continued section has to name, with the version it brings (null: marked removed). */
    due: ReadonlyMap<ItemId, ModelVersion | null>;
    /** Items an open question covers: an update may name them or not. */
    open: ReadonlySet<ItemId>;
    /** The names the format sheet allows an item, over every title its pages had. */
    names: ReadonlyMap<ItemId, RegExp>;
    /** The reply was stored with this request's report, so one has to be there if it has a section. */
    reported: boolean;
    /** A retry or a tool follow-up: the first request of its round. */
    repeats: RequestRecord | null;
    /** A cache warm request: the registered request it repeats. */
    registered: RequestRecord | null;
    /**
     * Under the shipped layout, whether the actions leave the chat's messages in front of the card as the last
     * committed request had them. Null where that is not known, or where nothing of the chat stands there.
     */
    chatStays: boolean | null;
    /** The compaction a person has pending for this section, however it was asked for. */
    asked: "now" | "expiry" | null;
};

/** An action the app refused although no rule lets it. */
export type Refusal = { action: number; rule: RuleId; expected: string; observed: string };

export type ModelResult = {
    expectations: Expectation[];
    required: RequiredRequest[];
    facts: RequestFacts[];
    registry: Registry;
    /** Waits long enough for a warm request that may not come: the action that forbids it, once for each. */
    silences: number[];
    refusals: Refusal[];
};

type Cause = Expectation["causes"][number];
type Touch = { rule: RuleId; because: number };
type Withdrawal = Touch & {
    how:
        | "deleted"
        | "off"
        | "module"
        | "version"
        | "never"
        | "hidden"
        | "trash"
        | "rekeyed"
        | "credential"
        | "switchedOff"
        | "sourceless";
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
    keyword: string | null;
    always: boolean;
    /** Its author's rules forbid keeping it while it is off (L-06). */
    fleeting: boolean;
    /** The comment its text is injected into (`@@inject_lore`): the target is found by its name, not by its slot. */
    into?: string;
    /** The names it had before. */
    formerly: string[];
    /** Its text is sent behind the chat, at a position, while it is active (L-20). */
    atDepth: boolean;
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
    /** The memory writer took it off its page (M-10). */
    dropped?: Touch;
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
    /** When the exchange that committed it started: its first request, where a retry or a tool call took more. */
    since: number;
    parsed: ParsedSection | null;
    held: Map<ItemId, Held>;
    front: Map<ItemId, { version: Version; because: number }>;
    /** The chat's messages in front of the card, where the layout has some there. */
    chat: ChatFront;
    /** Why there is no section to continue, once one was lost. */
    lost: number;
    /** `across`: a send on another connection came after it, and made no new base. */
    compact: { when: "now" | "expiry"; because: number; sure: boolean; across?: true } | null;
    /** What a compaction made now would hold: the versions active on the last send. */
    candidate: ReadonlySet<Version>;
    /** A page title changed since the base was composed. */
    renamed: boolean;
    /** An action whose effect on the section is an open question. */
    maybeRevoked: number | null;
    maybeLost: number | null;
    /** Every section committed since the last loss, with the exchange it belongs to: what a past span may share. */
    history: { turn: number; parsed: ParsedSection; held: Map<ItemId, Held> }[];
};

/** An item on one request. */
type View = {
    item: Item;
    withdrawn: Withdrawal | null;
    undecided: { gap: GapId; because: number } | null;
    /** A rule allows the item and none demands it. */
    optional: Touch | null;
    /** Sent outside the section, if at all: in the card, or behind the chat. */
    front: boolean;
    place: "section" | "front" | "chat";
    active: boolean;
    current: Version | null;
};
/** What an update has to say about a held or new item. */
type Transition = { to: Version | null; first: boolean; rule: RuleId };

/** One message of a person and its reply, each by an id that changes with its text. */
type Exchange = {
    send: number;
    tag: string;
    message: string;
    /** Null where the provider's answer was not taken. */
    reply: string | null;
    keywords: LoreSlot[];
    /** The app refused the send: whether it stored the message is not known. */
    unsure?: true;
};
/** Ids of messages in order. `unsure`: those that may or may not stand there too. */
type ChatFront = { ids: string[]; unsure: string[] };

type Registration = {
    record: RequestRecord;
    action: number;
    /** When its reply came: the time the warm requests count from. */
    at: number;
    last: number;
    ended: Touch | null;
    /** Content withdrawn while it was registered, restored later or not. */
    tainted: Map<ItemId, Touch>;
    quiet: boolean;
    sure: boolean;
    demanded: number;
    warms: number;
    silent: boolean;
};

const freshConnection = (because: number): Connection => ({
    previous: null,
    since: 0,
    parsed: null,
    held: new Map(),
    front: new Map(),
    chat: { ids: [], unsure: [] },
    lost: because,
    compact: null,
    candidate: new Set(),
    renamed: false,
    maybeRevoked: null,
    maybeLost: null,
    history: [],
});
const copyHeld = (held: Map<ItemId, Held>): Map<ItemId, Held> =>
    new Map([...held].map(([id, one]) => [id, { ...one, versions: new Set(one.versions), gaps: new Map(one.gaps) }]));
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const PREPARED_ONLY = new Set(["preview", "oocPreview"]);
/** The one further request each scripted reply calls for. No other send makes a second one. */
const FURTHER: Partial<Record<string, string>> = {
    unpunctuated: "autoContinue",
    rejected: "retry",
    http500: "retry",
    toolCall: "toolFollowUp",
};
const FURTHER_RULES: Partial<Record<string, RuleId>> = { autoContinue: "Q-10", retry: "Q-11", toolFollowUp: "Q-09" };
const ROUNDS = new Set(["send", "reroll", "continue", "autoContinue", "toolFollowUp", "retry"]);

const isDropped = (item: Item) => item.kind === "memory" && item.dropped !== undefined;

class Model {
    readonly registry = new Map<ItemId, Version[]>();
    readonly required: RequiredRequest[] = [];
    readonly silences: number[] = [];
    readonly refusals: Refusal[] = [];
    private readonly items = new Map<ItemId, Item>();
    private readonly pages = new Map<PageSlot, Page>();
    private readonly vars: Record<string, string>;
    private readonly connections = { A: freshConnection(-1), B: freshConnection(-1) };
    private connection: "A" | "B" = "A";
    private lastCommitted: "A" | "B" = "A";
    private committedAt = 0;
    /** Something a compaction made now would read from the lorebook changed since the last committed send. */
    private sourcesChanged = false;
    private trashed: { chat: boolean; character: boolean } = { chat: false, character: false };
    private character: { at: "A" | "B"; because: number } = { at: "A", because: -1 };
    private module: Withdrawal | null = null;
    private warming: { on: boolean; because: number };
    /** The memory's own switch in the chat. */
    private memoryOff: Withdrawal | null = null;
    /**
     * The registration in place. More than one where it is not known which request holds it: after a reply that may
     * not have replaced the older one, or an OOC answer (G25).
     */
    private registrations: Registration[] = [];
    /** The key both connections use now; undefined once deleted. */
    private credential: string | undefined;
    private folded = 0;
    /** Index of the last send, whose exchange the newest messages belong to. */
    private turn = -1;
    /** Index of the last wait: only that makes time pass. */
    private waited = -1;
    private keywords: LoreSlot[] = [];
    /** The chat as it stands, oldest first. */
    private exchanges: Exchange[] = [];
    /** The last action that rewrote or deleted a message. */
    private messagesTouched = -1;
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
                keyword: seed.activation === "always" ? null : seed.activation.keyword,
                always: seed.activation === "always",
                fleeting: seed.fleeting ?? false,
                into: world.lore.find(({ slot }) => slot === seed.injectInto)?.comment,
                formerly: [],
                atDepth: false,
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
            (other) =>
                other !== item &&
                !other.deleted &&
                other.at[this.character.at] !== null &&
                // The lore of a module that is off is not read at all.
                !(other.home === "module" && this.module) &&
                other.id === item.id,
        );
    }

    /** The entries this one's text goes into by their name now, and those that hold it from before. */
    private targetsOf(source: LoreItem): LoreItem[] {
        if (source.into === undefined) return [];
        return this.loreItems().filter(
            (item) =>
                item !== source &&
                (item.comment === source.into ||
                    (this.registry.get(item.item) ?? []).some(({ sources }) =>
                        sources.some((ref) => ref.startsWith(`${source.item}#`)),
                    )),
        );
    }

    /** Whether the rules of the entry or of a text injected into this version forbid keeping it while off (L-06, L-23). */
    private fleets(item: LoreItem, version: Version | null | undefined): boolean {
        return (
            item.fleeting || Boolean(version?.sources.some((ref) => this.lore(ref.split("#")[0] as LoreSlot)?.fleeting))
        );
    }

    /** An entry's stored key changes though nothing about it did (G9): so does that of the text it left elsewhere. */
    private rekeyed(item: LoreItem, because: number) {
        for (const one of [item, ...this.targetsOf(item)]) {
            this.markGap(one.item, "G9");
            this.maybeRevoke(one.item, because);
        }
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
        if (this.memoryOff) return this.memoryOff;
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
        for (const target of this.targetsOf(source)) target.touch = { rule, because };
    }

    private taint(items: Item[], touch: Touch) {
        for (const { tainted } of this.registrations) for (const item of items) tainted.set(item.item, touch);
    }

    private endRegistration(rule: RuleId, because: number) {
        for (const registered of this.registrations) registered.ended ??= { rule, because };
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
            const action = actions[this.folded];
            if (outcome?.result === "refused") this.refused(action, this.folded, outcome.detail ?? "no reason given");
            if (outcome?.result !== "applied") continue;
            if (/^(lore|module|version|character)/.test(action.type)) this.sourcesChanged = true;
            if (action.type !== "advance" && action.type !== "preview") {
                for (const registered of this.registrations) registered.quiet = false;
            }
            this.apply(action, this.folded, outcome.at);
        }
    }

    /**
     * An action the app refused. A compaction a person asks for is made or scheduled (R-10), unless nothing is held,
     * nothing would be freed or the lorebook changed since the last send. A send is refused for an override without
     * its entry (L-16); the other refusals the sheet names, a budget or a cap (L-19, M-05), cannot arise in the
     * device's worlds (format sheet W-3). Of any other refused action the sheet says nothing.
     */
    private refused(action: Action, index: number, observed: string) {
        if (action.type === "send") {
            const tag = messageTag(index);
            const message = `message ${index}`;
            this.exchanges.push({ send: index, tag, message, reply: null, keywords: [], unsure: true });
        }
        if (this.trashed.chat || this.trashed.character) return;
        if (action.type === "compact") {
            const held = this.connections[this.lastCommitted];
            if (this.connection !== this.lastCommitted || !held.previous || held.compact) return;
            if (held.maybeLost !== null || held.maybeRevoked !== null) return;
            if (action.when === "expiry" ? this.trace.sequence.world.assumedCacheMinutes === 0 : !this.freeable(held)) {
                return;
            }
            this.refusals.push({ action: index, rule: "R-10", expected: `a compaction (${action.when})`, observed });
        } else if (["send", "reroll", "continue", "preview", "ooc"].includes(action.type)) {
            if (this.credential === undefined || this.orphan()) return;
            // One that reached the provider was taken; what it answered is another matter (Q-15).
            if (this.trace.requests.some((record) => record.sent && record.action === index)) return;
            this.refusals.push({ action: index, rule: "L-16", expected: `an accepted ${action.type}`, observed });
        }
    }

    /** Whether a compaction made now would surely leave something out and keep something. */
    private freeable({ held, candidate, parsed }: Connection): boolean {
        if (this.sourcesChanged || candidate.size === 0) return false;
        const left = [...held.values()].some(({ versions }) => [...versions].some((one) => !candidate.has(one)));
        return left || parsed!.updates.length > 0;
    }

    /** An entry whose switch in the chat outlived it (L-16). */
    private orphan() {
        return this.loreItems().find((item) => item.off && (item.deleted || item.at[this.character.at] === null));
    }

    private apply(action: Action, index: number, at: number) {
        switch (action.type) {
            case "send":
                this.turn = index;
                this.keywords = this.named(action.keywords);
                this.exchanges.push({
                    send: index,
                    tag: messageTag(index),
                    message: `message ${index}`,
                    reply: `reply ${index}`,
                    keywords: this.keywords,
                });
                return;
            case "messageEdit": {
                const exchange = this.exchanges.find(({ send }) => send === action.send);
                if (!exchange) return;
                this.messagesTouched = index;
                if (action.part === "reply") exchange.reply = `reply ${action.send} of ${index}`;
                else {
                    exchange.tag = editedTag(action.send, index);
                    exchange.message = `message ${action.send} of ${index}`;
                }
                return;
            }
            case "messageDelete": {
                this.messagesTouched = index;
                this.exchanges = this.exchanges.filter(({ send }) => send !== action.send);
                const last = this.exchanges.findLast(({ unsure }) => !unsure);
                this.turn = last?.send ?? -1;
                this.keywords = last?.keywords ?? [];
                return;
            }
            case "reroll":
                this.renewReply(index);
                // The reply leaves the prompt, and with it the only source of an event recorded from it (M-17).
                for (const item of this.items.values()) {
                    if (item.kind !== "memory" || item.part !== "event" || item.source !== this.turn) continue;
                    item.deleted ??= { rule: "M-17", because: index, how: "sourceless" };
                }
                return;
            case "continue":
                this.renewReply(index);
                return;
            case "preview":
            case "ooc":
                return;
            case "advance":
                this.waited = index;
                this.demandWarm(at, action.ms, action.warm !== undefined);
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
                item.atDepth = action.at === "depth";
                item.touch = { rule: item.atDepth ? "L-20" : shared ? "L-09" : "L-07", because: index };
                this.touchTargets(item, "L-23", index);
                this.register(item);
                return;
            }
            case "loreRename": {
                const item = this.lore(action.slot);
                if (!item) return;
                item.formerly.push(item.comment);
                item.comment = action.comment;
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
                for (const twin of twins) this.rekeyed(twin, index);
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
                    formerly: [],
                    atDepth: false,
                    keyword: like.keyword,
                    always: like.always,
                    fleeting: false,
                    texts: [{ text: action.text, marker: action.marker }],
                    at: this.versioned(like) ? { A: null, B: null, [this.character.at]: 0 } : { A: 0, B: 0 },
                    touch: { rule: action.type === "loreTwin" ? "L-17" : "L-24", because: index },
                    created: index,
                };
                this.items.set(action.slot, item);
                this.register(item);
                if (sameId) this.rekeyed(like, index);
                return;
            }
            case "loreOff": {
                const item = this.lore(action.slot);
                if (!item) return;
                item.off = { rule: "L-12", because: index, how: "off" };
                this.withdrawLore(item, item.off);
                // To the others of its id it goes as a deleted one does (G9), and comes back below.
                for (const twin of this.twins(item)) this.rekeyed(twin, index);
                return;
            }
            case "loreOn": {
                const item = this.lore(action.slot);
                if (!item) return;
                item.off = undefined;
                this.restoreLore([item], index);
                for (const twin of this.twins(item)) this.rekeyed(twin, index);
                return;
            }
            case "loreActivation": {
                const item = this.lore(action.slot);
                if (!item) return;
                item.always = action.to === "always";
                item.touch = { rule: item.always && !item.fleeting ? "L-20" : "L-24", because: index };
                // Its key is one of the fields that tell entries of one id apart (L-09), and its text is the same.
                if (this.twins(item).length > 0) this.rekeyed(item, index);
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
            case "writerDrop":
            case "dropUndo": {
                const item = this.items.get(action.item);
                if (item?.kind !== "memory") return;
                item.dropped = action.type === "writerDrop" ? { rule: "M-10", because: index } : undefined;
                item.touch = { rule: item.dropped ? "M-10" : "M-04", because: index };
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
            case "memorySwitch":
                this.memoryOff = action.on ? null : { rule: "M-29", because: index, how: "switchedOff" };
                for (const connection of Object.values(this.connections)) {
                    // The stored section belongs to one set of memory settings (R-01).
                    if (connection.previous) connection.maybeLost = index;
                }
                for (const item of this.items.values()) {
                    if (item.kind !== "memory") continue;
                    if (action.on) this.markGap(item.item, "G10");
                    if (action.on && item.part !== "event") item.touch = { rule: "M-04", because: index };
                }
                return;
            case "chatTrash":
                this.trashed.chat = true;
                this.endRegistration("Q-18", index);
                this.loseSections(index);
                return;
            case "characterTrash":
                this.trashed.character = true;
                this.endRegistration("Q-18", index);
                for (const connection of Object.values(this.connections)) {
                    if (connection.previous) connection.maybeLost = index;
                }
                for (const item of this.items.keys()) this.markGap(item, "G2");
                return;
            case "chatRestore":
                this.trashed.chat = false;
                return;
            case "characterRestore":
                this.trashed.character = false;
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
            case "compact": {
                // The panel shows, and compacts, what the last send committed. After one that left no section it has
                // nothing to compact, so an accepted one is for a section of another connection, if any.
                const held = this.connections[this.lastCommitted];
                const other = this.connections[this.lastCommitted === "A" ? "B" : "A"];
                if (held.previous) held.compact = { when: action.when, because: index, sure: true };
                else if (other.previous) other.compact = { when: action.when, because: index, sure: false };
                return;
            }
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

    /** The last reply is another text now. The chat ended with it, so no refused message was stored behind it. */
    private renewReply(index: number) {
        while (this.exchanges.at(-1)?.unsure) this.exchanges.pop();
        const last = this.exchanges.at(-1);
        if (last) last.reply = `reply ${last.send} of ${index}`;
    }

    /** Whether history may be left out for want of room. */
    private get tight() {
        return this.trace.sequence.world.maxContext !== undefined;
    }

    private get shipped() {
        return this.trace.sequence.world.layout === "shipped";
    }

    /**
     * What of the chat stands in front of the card: under the shipped layout, all but its last message (the layout's
     * template; format sheet W-3: no history is trimmed). The last one is the message being answered, also on a reroll,
     * whose reply is gone (W-2); on a Continue and on a preview after a reply it is the reply.
     */
    private chatFront(record: RequestRecord): ChatFront {
        const out: ChatFront = { ids: [], unsure: [] };
        if (!this.shipped) return out;
        const answers = ["send", "retry", "toolFollowUp"].includes(record.kind) && !record.fresh;
        const last = answers || record.kind === "autoContinue" ? record.action : this.turn;
        for (const { send, message, reply, unsure } of this.exchanges) {
            if (send >= last) continue;
            const ids = [message, ...(reply === null ? [] : [reply])];
            (unsure ? out.unsure : out.ids).push(...ids);
        }
        if (["continue", "autoContinue", "preview"].includes(record.kind)) {
            out.ids.push(this.exchanges.find(({ send }) => send === last)?.message ?? `message ${last}`);
            out.unsure.push(...this.exchanges.flatMap(({ send, message }) => (send > last ? [message] : [])));
        }
        return out;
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
        this.touchTargets(item, "L-22", gone.because);
        // The targets' versions that held this text name the source, so only those are ever looked at.
        this.taint([item, ...this.targetsOf(item)], { rule: "Q-18", because: gone.because });
    }

    private restoreLore(items: LoreItem[], because: number) {
        for (const item of items) {
            item.touch = { rule: "L-24", because };
            this.markGap(item.item, "G10");
            this.touchTargets(item, "L-24", because);
            for (const target of this.targetsOf(item)) this.markGap(target.item, "G10");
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

    /**
     * A quiet wait long enough: the registered send must have been warmed (the control of R6), and again after each
     * further interval, up to five times (Q-16). A registration that ended must stay silent through such a wait. One
     * whose warm request fails in this wait is due that request alone: there is no retry.
     */
    private demandWarm(at: number, waited: number, failing: boolean) {
        for (const registered of this.registrations) {
            if (registered.ended && !registered.silent && waited >= WARM_WITHIN_MS) {
                registered.silent = true;
                this.silences.push(registered.ended.because);
            }
        }
        const [registered, other] = this.registrations;
        if (!registered || other || registered.ended || !registered.quiet || !registered.sure) return;
        const passed = Math.floor((at - registered.at) / WARM_WITHIN_MS);
        const due = Math.min(WARM_CALLS_MAX, passed, failing ? registered.demanded + 1 : WARM_CALLS_MAX);
        while (registered.demanded < due) {
            const count = ++registered.demanded;
            this.required.push({
                afterAction: registered.action,
                kind: "warm",
                rule: "Q-16",
                withinMs: registered.at - registered.record.at + count * WARM_WITHIN_MS,
                ...(count > 1 && { count }),
            });
        }
    }

    // -- One request ------------------------------------------------------------------------------------------

    /** The entries whose keyword a message sent now holds: one that is always active has none to give. */
    private named(slots: LoreSlot[]): LoreSlot[] {
        return slots.filter((slot) => !this.lore(slot)?.always);
    }

    /** Whether the exchange of this send was deleted. */
    private gone(send: number): boolean {
        const { actions } = this.trace.sequence;
        return actions.slice(0, this.folded).some((one, index) => {
            const applied = this.trace.outcomes.find((outcome) => outcome.index === index)?.result === "applied";
            return applied && one.type === "messageDelete" && one.send === send;
        });
    }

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
            keywords = action?.type === "send" ? this.named(action.keywords) : this.keywords;
        }
        this.scan = { action: record.action, keywords };
        return keywords;
    }

    private views(slots: LoreSlot[]): Map<ItemId, View> {
        const words = new Set(slots.map((slot) => this.lore(slot)?.keyword));
        const matches = (item: LoreItem) => item.always || words.has(item.keyword);
        const views = new Map<ItemId, View>();
        for (const item of this.items.values()) {
            const withdrawn = this.withdrawal(item);
            const view: View = {
                item,
                withdrawn,
                undecided: null,
                optional: null,
                front: false,
                place: "section",
                active: false,
                current: null,
            };
            views.set(item.item, view);
            if (item.kind === "lore") {
                // One whose own rules can turn it off is not sent in the card (L-02).
                view.front = item.always && !item.fleeting && !item.atDepth;
                if (view.front) view.place = "front";
                if (withdrawn) continue;
                const injecting = this.loreItems().filter(
                    (source) => source !== item && source.into !== undefined && !this.withdrawal(source),
                );
                const sources = this.isSource(item) ? [] : injecting.filter(({ into }) => into === item.comment);
                if (sources.length > 0) {
                    const double = this.loreItems().find(
                        (other) =>
                            other !== item &&
                            !this.isSource(other) &&
                            !this.withdrawal(other) &&
                            other.comment === item.comment,
                    );
                    if (double) view.undecided = { gap: "G18", because: double.created };
                } else if (injecting.some(({ into }) => item.formerly.includes(into!))) {
                    view.undecided = { gap: "G5", because: item.touch.because };
                }
                view.active = !view.undecided && matches(item);
                if (item.atDepth && view.active) Object.assign(view, { front: true, place: "chat" });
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
            if (view.front) view.place = "front";
            if (withdrawn) continue;
            view.current = this.register(item);
            if (item.dropped) continue;
            const other = item.to ? this.pages.get(item.to)?.trash : undefined;
            // The page it names is in the trash: that page takes its name back, and no rule demands the item (M-27).
            if (other) view.optional = { rule: "M-27", because: other.because };
            view.active = !view.optional && item.part !== "event";
        }
        return views;
    }

    /** An entry whose text goes into another entry: it is never an item of its own. */
    private isSource(item: Item): boolean {
        return item.kind === "lore" && item.into !== undefined;
    }

    /** What the section has to be told, were it continued. */
    private transitions(connection: Connection, views: Map<ItemId, View>): Map<ItemId, Transition> {
        const out = new Map<ItemId, Transition>();
        for (const [id, view] of views) {
            if (view.front || view.withdrawn || view.undecided || view.optional || this.isSource(view.item)) continue;
            const held = connection.held.get(id);
            if (view.active) {
                if (held?.shown === view.current) continue;
                let rule = view.item.touch.rule;
                if (held && view.item.kind === "lore") {
                    if (held.shown === null) {
                        const own = [...held.versions].some((version) => this.fleets(view.item as LoreItem, version));
                        rule = own && rule !== "L-07" ? "L-06" : "L-08";
                    } else if (held.versions.has(view.current!)) rule = "L-27";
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
            if (!held?.shown || this.versionWithdrawal(held.shown)) continue;
            if (item.kind !== "lore") {
                if (item.dropped) out.set(id, { to: null, first: false, rule: "M-10" });
                continue;
            }
            const { shown } = held;
            const textIndex = this.textIndex(item);
            if (shown.textIndex !== textIndex) {
                out.set(id, { to: null, first: false, rule: "L-08" });
            } else if (this.fleets(item, shown)) {
                out.set(id, { to: null, first: false, rule: item.fleeting ? "L-06" : "L-23" });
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
            due: new Map(),
            open: new Set(),
            names: this.nameForms(),
            reported: false,
            repeats: null,
            registered: null,
            chatStays: null,
            asked: null,
        };
        this.expectCredential(expectation);
        if (record.kind === "warm") this.expectWarm(record, expectation, facts);
        else if (record.kind === "memoryWriter" || record.kind === "translation") this.expectWithdrawn(expectation);
        else if (record.kind === "ooc" || record.kind === "oocPreview") {
            this.expectOoc(record, expectation, facts);
            if (record.kind === "ooc" && record.sent) this.registerWarm(record);
        } else this.expectRound(record, connection, expectation, facts);
        return { expectation, facts };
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
        this.expectAsked(record, out, facts);
        if (connection.previous && this.lastCommitted !== record.connection) {
            for (const held of connection.held.values()) {
                for (const version of held.versions) {
                    if (version !== held.shown && !held.gaps.has(version)) held.gaps.set(version, "G14");
                }
            }
        }
        facts.asked = connection.compact?.when ?? null;
        if (this.shipped && this.messagesTouched >= 0) {
            out.notJudged = [{ gap: "G29", because: this.messagesTouched }];
        }
        if (this.tight) out.notJudged = [...(out.notJudged ?? []), { gap: "G31", because: record.action }];
        this.expectHistory(record, out);
        const transitions = this.transitions(connection, views);
        for (const [id, view] of views) this.classify(record, connection, view, transitions.get(id), out, facts);
        this.expectTitles(views, out, facts.newBase);
        const front = this.frontOf(views);
        this.expectMemoryLines(record, views, out);
        out.causes = this.causes(record, connection, views, transitions, front, out, facts);
        this.nameOpen(out);
        facts.due = new Map([...transitions].map(([id, { to }]) => [id, to]));
        facts.open = new Set(
            [...views].flatMap(([id, { item, undecided, optional }]) => {
                const event = item.kind === "memory" && item.part === "event";
                return undecided || optional || event || connection.held.get(id)?.gaps.size ? [id] : [];
            }),
        );
        facts.active = new Set([...views].filter(([, view]) => view.active && !view.front).map(([id]) => id));
        if (record.sent) this.registerWarm(record);
        if (record.sent && ROUNDS.has(record.kind)) {
            for (const [item, view] of views) {
                if (view.active) this.activations.push({ turn: this.turn, item, version: view.current! });
            }
        }
        facts.reported = this.finished(record);
        if (facts.reported || this.commits(record)) this.commit(record, connection, views, transitions, front, facts);
    }

    /** Reasons beside changed text in front among which no rule picks the name (G27, G28). */
    private nameOpen(out: Expectation) {
        const moved = out.causes.find(({ reason, force }) => reason === "prefixChanged" && force === "mandatory");
        if (!this.shipped || !moved) return;
        const open = out.causes.flatMap(({ reason, because }): { gap: GapId; because: number }[] => {
            if (["expired", "patchCount", "itemChanges", "stalePercent", "patchTokens"].includes(reason)) {
                return [{ gap: "G27", because: moved.because }];
            }
            const action = this.trace.sequence.actions[because];
            const late = reason === "compact" && action?.type === "compact" && action.when === "expiry";
            return late ? [{ gap: "G28", because }] : [];
        });
        // One for each gap: how many limits were reached at once makes no difference to the question.
        const once = open.filter(({ gap }, index) => open.findIndex((one) => one.gap === gap) === index);
        if (once.length > 0) out.notJudged = [...(out.notJudged ?? []), ...once];
    }

    /** Whether the actions call for this request at all: a second one of a send, or a send the product must refuse. */
    private expectAsked(record: RequestRecord, out: Expectation, facts: RequestFacts) {
        if (!record.sent) return;
        const action = this.trace.sequence.actions[record.action];
        const orphan = this.orphan();
        if (orphan) {
            const { because } = orphan.deleted ?? orphan.deletedAt?.[this.character.at] ?? this.character;
            out.request = { verdict: "forbidden", rule: "L-16", because };
        }
        const rule = FURTHER_RULES[record.kind];
        if (!rule) return;
        const before = this.trace.requests.filter(
            (other) => other.seq < record.seq && other.action === record.action && ROUNDS.has(other.kind),
        );
        const asked = action?.type === "send" && FURTHER[action.reply] === record.kind && before.length === 1;
        if (!asked) out.request = { verdict: "forbidden", rule, because: record.action };
        else if (record.kind !== "autoContinue") facts.repeats = before[0];
    }

    /**
     * The chat's own messages, told apart by their tags. Only a prompt that does not fit loses history (R-08), and in
     * the device's worlds every prompt fits (format sheet W-3), so each message sent so far stands there once. A
     * question about a past span leaves nothing in the chat (Q-08).
     */
    private expectHistory(record: RequestRecord, out: Expectation) {
        this.trace.sequence.actions.slice(0, record.action + 1).forEach((action, index) => {
            // A refused send may have stored its message.
            const known =
                index === record.action || this.trace.outcomes.find((one) => one.index === index)?.result === "applied";
            if (!known) return;
            if (action.type === "send") {
                const exchange = this.exchanges.find(({ send }) => send === index);
                // Nor which messages a small context leaves out (G31): only the one being answered is sure.
                if (this.tight && this.placeOf(record, index) === "front") return;
                // No rule says what a deleted message leaves behind (G29).
                if (!exchange && index !== record.action) return;
                const place = this.shipped && record.section && { place: this.placeOf(record, index) };
                const text = exchange?.tag ?? messageTag(index);
                out.requiredText.push({ text, times: 1, rule: "R-08", ...place });
            }
            if (action.type === "ooc") out.requiredText.push({ text: questionTag(index), times: 0, rule: "Q-08" });
        });
    }

    /** Where the message of a send stands under the shipped layout: the last message of the chat behind the card. */
    private placeOf(record: RequestRecord, send: number): "front" | "behind" {
        if (["continue", "autoContinue", "preview"].includes(record.kind)) return "front";
        const answers = record.kind !== "reroll" && !record.fresh;
        return send === (answers ? record.action : this.turn) ? "behind" : "front";
    }

    /** The precedence sentence (M-30) and the line with the current turn (M-28), while memory shows anything. */
    private expectMemoryLines(record: RequestRecord, views: Map<ItemId, View>, out: Expectation) {
        const memory = [...views.values()].filter(({ item }) => item.kind === "memory");
        const shown = memory.filter(({ active }) => active);
        if (shown.length > 0) {
            const place = shown.some(({ front }) => front) ? "front" : "section";
            out.requiredText.push({ text: PRECEDENCE_SENTENCE, times: 1, rule: "M-30", place });
            const { actions } = this.trace.sequence;
            const sends = this.trace.outcomes.filter(
                ({ index }) => index <= this.turn && actions[index].type === "send" && !this.gone(index),
            );
            // A refused send may have stored its message, so the turn's number is known only without one.
            const known =
                (record.kind === "send" || record.kind === "reroll") &&
                sends.every(({ index, result }) => result === "applied" || index === this.turn);
            out.currentPoint = { times: 1, rule: "M-28", ...(known && { turn: sends.length }) };
        } else if (this.pages.size === 0 ? memory.length === 0 : this.memoryOff) {
            out.requiredText.push({ text: PRECEDENCE_SENTENCE, times: 0, rule: this.memoryOff ? "M-29" : "M-30" });
            out.currentPoint = { times: 0, rule: this.memoryOff ? "M-29" : "M-28" };
        }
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
            else if (view.optional && version === current) {
                const { rule, because: trashed } = view.optional;
                out.may.push({ ...claim(rule, trashed), ends: "withdrawal", place: "section" });
            } else if (this.isSource(item)) out.may.push({ ...claim("L-21"), ends: "withdrawal" });
            else if (item.kind === "memory" && item.part === "event") {
                out.may.push({ ...claim("M-16"), ends: "withdrawal" });
            } else if (view.active && version === current) {
                const front = item.touch.rule === "L-20" || view.place === "chat" ? "L-20" : "L-02";
                const rule = view.front && lore ? front : (change?.rule ?? item.touch.rule);
                out.must.push({ ...claim(rule), place: view.place });
            } else if (view.front) {
                out.mustNot.push(claim(lore ? (view.place === "chat" ? "L-20" : "L-02") : "M-01"));
            } else if (held && change?.to === version) out.must.push({ ...claim(change.rule), place: "section" });
            else if (!held?.versions.has(version)) {
                const waiting = lore && !view.active && version === current && item.touch.rule === "L-07";
                out.mustNot.push(claim(lore ? (waiting ? "L-08" : "L-24") : "M-01"));
            } else if (held.gaps.has(version)) out.noRule.push({ version, gap: held.gaps.get(version)!, because });
            else if (change?.rule === "L-25") out.noRule.push({ version, gap: "G11", because });
            else {
                const off = lore && !view.active && !change;
                const old = change?.rule ?? (lore ? "L-07" : item.dropped ? "M-10" : "M-03");
                out.may.push({
                    ...claim(off ? "L-05" : old, off ? record.action : because),
                    ends: "newBase",
                    place: "section",
                });
            }
        }
        if (view.front || view.withdrawn || view.undecided || view.optional || this.isSource(item)) return;
        if (item.kind === "memory" && item.part === "event") return;
        const rule = change?.rule ?? item.touch.rule;
        if (view.active) out.reading.push({ item: item.item, allow: [current!], rule });
        else if (held) {
            if (change) out.reading.push({ item: item.item, allow: [change.to ?? "absent"], rule });
            // The section keeps the item as sent; only an open question lets an update take it away.
            else if (held.shown) {
                const open = held.gaps.size > 0;
                out.reading.push({
                    item: item.item,
                    allow: [held.shown, ...(open ? ["absent" as const] : [])],
                    rule: "L-05",
                });
            } else {
                const rule = !lore ? "M-10" : item.fleeting ? "L-06" : "L-08";
                out.reading.push({ item: item.item, allow: ["absent"], rule });
            }
        }
    }

    /**
     * A page's titles. A page set to `never` is not named at all (M-13). A renamed one: only a new base has to take
     * the new title into its item names (M-15, G23), as the item's own page and as the other page of a relationship.
     */
    private expectTitles(views: Map<ItemId, View>, out: Expectation, newBase: boolean, demand = true) {
        if (this.memoryOff) return;
        for (const page of this.pages.values()) {
            const own = page.titles
                .map((title, index) => ({ title, index }))
                .filter(({ title }) => {
                    return ![...this.pages.values()].some((one) => one !== page && one.titles.includes(title));
                });
            if (page.never) {
                const { rule, because } = page.never;
                for (const one of own) {
                    out.mustNot.push({ version: this.titleVersion(page, one, "anywhere"), rule, because });
                }
                continue;
            }
            if (page.renamed === undefined || page.trash) continue;
            const shows = [...views.values()].some(
                (view) => view.item.kind === "memory" && view.item.page === page.slot && view.active && !view.front,
            );
            for (const one of own) {
                const version = this.titleVersion(page, one, "names");
                const claim: Claim = { version, rule: "M-15", because: page.renamed };
                if (one.title === page.title) {
                    if (shows && newBase && demand) out.must.push(claim);
                    else out.may.push({ ...claim, ends: "withdrawal" });
                } else if (newBase) out.mustNot.push(claim);
                else out.noRule.push({ version, gap: "G23", because: page.renamed });
            }
        }
    }

    private titleVersion(page: Page, { title, index }: { title: string; index: number }, where: "names" | "anywhere") {
        const item = `${page.slot}.${where === "names" ? "title" : "named"}`;
        const versions = this.registry.get(item) ?? [];
        this.registry.set(item, versions);
        versions[index] ??= {
            item,
            version: index + 1,
            owner: "memory",
            marker: title,
            text: title,
            needles: where === "names" ? [`[${title}: `, `: relationship with ${title}]`] : [title],
            title: where,
            key: title,
            textIndex: index,
            sources: [],
            value: "",
            body: title,
        };
        return versions[index];
    }

    /** What the format sheet's table lets each item be called, with any title its pages had. */
    private nameForms(): Map<ItemId, RegExp> {
        const titles = (slot: PageSlot | null | undefined) =>
            `(?:${(slot ? (this.pages.get(slot)?.titles ?? []) : []).map(escaped).join("|")})`;
        const forms = new Map<ItemId, RegExp>();
        for (const item of this.items.values()) {
            if (item.kind === "lore") {
                forms.set(item.item, /^Lore(?: \(\d+\))?$/);
                continue;
            }
            if (item.part === "event") continue;
            const what = {
                goal: `goals: ${escaped(item.label ?? "")}`,
                condition: `condition: ${escaped(item.label ?? "")}`,
                relationship: `relationship with ${titles(item.to)}`,
                fact: "fact",
                currentState: "currentState",
                identity: "identity",
                note: "note",
            }[item.part];
            forms.set(item.item, new RegExp(`^${titles(item.page)}: ${what}(?: \\(\\d+\\))?$`));
        }
        return forms;
    }

    /** Whether the base still names an item by a title its page no longer has: a new one would differ. */
    private showsOldTitle(connection: Connection): boolean {
        const old = [...this.pages.values()].flatMap(({ title, titles }) => titles.filter((one) => one !== title));
        return connection.parsed!.base.some(({ name }) =>
            old.some((title) => name.startsWith(`${title}: `) || name.endsWith(`: relationship with ${title}`)),
        );
    }

    private frontOf(views: Map<ItemId, View>): Connection["front"] {
        const front: Connection["front"] = new Map();
        for (const [id, view] of views) {
            if (view.place === "front" && view.active && !this.isSource(view.item)) {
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
            return causes.find((cause) => cause.reason === reason)!;
        };
        const { previous } = connection;
        if (!previous) {
            add("initial", "R-01", connection.lost);
            return causes;
        }
        if (connection.maybeLost !== null) add("initial", "R-01", connection.maybeLost, false);

        // Text that may not be sent any more. What a compaction made before the withdrawal had already left out is
        // gone from the section put in place of the sent one, and no rule says which of the two the name is about (G26).
        const made = connection.compact?.when === "now" ? connection.compact : null;
        let named = false;
        for (const [id, held] of connection.held) {
            const view = views.get(id);
            for (const version of held.versions) {
                const gone = this.versionWithdrawal(version) ?? view?.withdrawn;
                if (!gone) continue;
                add("revoked", "R-05", gone.because);
                if (made && gone.because > made.because && !connection.candidate.has(version)) {
                    out.noRule.push({ version, gap: "G26", because: gone.because });
                } else named = true;
            }
            const open = view?.undecided ?? view?.optional;
            if (open) add("revoked", "R-05", open.because, false);
            // Held in the section and now sent in front: it would stand in the request twice.
            if (view?.front && !view.withdrawn) add("promoted", "R-06", view.item.touch.because);
            // Whether copies from before a restore or a version switch may stay is open, and so is giving them up.
            if (view && [...held.gaps.values()].some((gap) => gap === "G10" || gap === "G19")) {
                add("revoked", "R-05", view.item.touch.because, false);
            }
        }
        const revoked = causes.find(({ reason, force }) => reason === "revoked" && force === "mandatory");
        if (revoked && !named) revoked.nameOpen = "G26";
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
        const total = (versions: Iterable<Version> = counted) =>
            [...versions].reduce((sum, version) => sum + version.text.length - version.sources.length, 0);
        if (total() > this.limits.loreBudget) {
            const budget = add("budget", "R-07", record.action);
            // What the compaction made before had already left out may no longer count (G26, as for a withdrawal).
            const active = new Set([...views.values()].map((view) => view.active && view.current));
            const left = [...counted].filter((version) => !connection.candidate.has(version) && !active.has(version));
            const kept = [...counted].filter((version) => !left.includes(version));
            if (made && left.length > 0 && total(kept) <= this.limits.loreBudget) {
                budget.nameOpen = "G26";
                out.noRule.push({ version: left[0], gap: "G26", because: made.because });
            }
        }
        // Whether an entry under an open question is active is not known, so neither is its share. Nor does T-01 say
        // whether text to inject counts as an active entry while its target is off.
        for (const { item, undecided, active, current } of views.values()) {
            if (item.kind !== "lore" || !current) continue;
            const homeless =
                active && this.isSource(item) && !this.targetsOf(item).some((target) => views.get(target.item)?.active);
            if (undecided || homeless) counted.add(current);
        }
        // A text that was marked removed and comes back is sent twice and is still one version. T-01 counts "once per
        // version", so the second copy is not demanded, and the app may count it.
        const { base = [], updates = [] } = facts.previousParsed ?? {};
        const copies = [...base, ...updates.flatMap(({ blocks }) => blocks)].flatMap(({ body, owner }) => {
            const version = owner === "lore" && body !== null ? versionOf(body, this.registry) : null;
            return version ? [version as Version] : [];
        });
        for (const [id, { active, current }] of views) {
            if (active && current && connection.held.get(id)?.shown !== current) copies.push(current);
        }
        const again = copies.filter((version, index) => copies.indexOf(version) !== index);
        const twice = again.reduce((sum, { owner, text, sources }) => {
            return owner === "lore" ? sum + text.length - sources.length : sum;
        }, 0);
        if (total() + twice > this.limits.loreBudget) add("budget", "R-07", record.action, false);

        // A new base that would say exactly what the section says is not composed: nothing to update or drop.
        const keptOff = [...connection.held].some(
            ([id, held]) =>
                held.shown && !views.get(id)?.active && !views.get(id)?.undecided && !views.get(id)?.optional,
        );
        const settled =
            facts.previousParsed!.updates.length === 0 &&
            transitions.size === 0 &&
            !keptOff &&
            !this.showsOldTitle(connection);
        const differs = !settled;

        const moved = [...new Set([...connection.front.keys(), ...front.keys()])].filter(
            (id) => connection.front.get(id)?.version !== front.get(id)?.version,
        );
        for (const id of moved) {
            const item = this.items.get(id)!;
            add("prefixChanged", "R-09", this.withdrawal(item)?.because ?? item.touch.because, differs);
        }
        // Under the shipped layout the chat up to its last message stands in front of the card too, so a new message,
        // a Continue and a rewritten or deleted earlier message change that text; a reroll does not.
        const chat = this.chatFront(record);
        const same = (a: string[], b: string[]) => a.join("|") === b.join("|");
        const open = [...views].some(
            ([id, view]) => view.undecided || view.optional || connection.held.get(id)?.gaps.size,
        );
        // The order of a page's facts is no row's: a new base may hold the same ones in another order (G30).
        const placed = [...views.values()].flatMap(({ item, active }) =>
            active && item.kind === "memory" && item.part === "fact" ? [item.page] : [],
        );
        const reordered = placed.some((page, index) => placed.indexOf(page) !== index);
        const touched = this.messagesTouched > previous.action ? this.messagesTouched : record.action;
        const known = this.shipped && !this.tight && chat.unsure.length + connection.chat.unsure.length === 0;
        facts.chatStays = known ? same(chat.ids, connection.chat.ids) : null;
        if (this.tight) {
            add("prefixChanged", "R-09", record.action, false);
            add("context", "R-08", record.action, false);
        } else if (!same(chat.ids, connection.chat.ids)) {
            // With nothing to say anew the section is not composed again, whatever stands in front (R-09).
            if (differs || open || reordered) add("prefixChanged", "R-09", touched, differs);
            if (!differs && reordered) out.notJudged = [...(out.notJudged ?? []), { gap: "G30", because: touched }];
        } else if (!same(chat.unsure, connection.chat.unsure)) add("prefixChanged", "R-09", touched, false);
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
        // A retry and a tool follow-up are judged as of the assembly of the request they repeat (Q-09, Q-11).
        const now = facts.repeats?.at ?? record.at;
        const elapsed = now - previous.at;
        // The sheet counts from the start of "the last successful send's request". After a retry or a tool call that
        // is the first or the last request of the send: between the two an expiry is allowed, not due.
        const longest = now - connection.since;
        const { compact } = connection;
        if (compact && (compact.when === "now" || (lifetime > 0 && longest >= lifetime))) {
            // Scheduled, it is due on the first send after the last committed one's lifetime, on whatever connection.
            const past = elapsed >= lifetime && now - this.committedAt >= lifetime;
            const sure = compact.sure && (compact.when === "now" || past);
            const cause = add("compact", "R-10", compact.because, sure && differs);
            if (compact.across && compact.when === "expiry") cause.across = true;
        }
        // Whether "the first send" may be one on another connection is not said.
        const elsewhere = this.connections[record.connection === "A" ? "B" : "A"];
        if (elsewhere.compact?.when === "expiry" && elsewhere.previous && now - elsewhere.previous.at >= lifetime) {
            add("compact", "R-10", elsewhere.compact.because, false);
        }
        if (policy.onCacheExpiry && lifetime > 0 && longest >= lifetime) {
            add("expired", "R-15", this.waited, elapsed >= lifetime && differs);
        }

        // The policy's limits: exact when the section was continued, predicted when it was not.
        const usage = facts.newBase
            ? this.predict(connection, transitions, front)
            : { ...measureSection(facts.parsed), exact: true };
        // An item under an open question may or may not have been part of the update a limit was reached with.
        const unsure = [...views.values()].some(({ front, undecided, optional }) => !front && (undecided || optional));
        if (facts.newBase && unsure) {
            if (policy.patchCount !== null) add("patchCount", "R-12", record.action, false);
            if (policy.itemChanges !== null) add("itemChanges", "R-13", record.action, false);
            if (policy.stalePercent !== null) add("stalePercent", "R-14", record.action, false);
            if (policy.patchTokens !== null) add("patchTokens", "R-14", record.action, false);
        }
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

    /** A request after this one of the same action, the fresh one left out. */
    private following(record: RequestRecord) {
        return this.trace.requests.find(
            (other) =>
                other.seq > record.seq && other.action === record.action && ROUNDS.has(other.kind) && !other.fresh,
        );
    }

    /** Whether its response was accepted and stored: the last request of an action that applied. */
    private finished(record: RequestRecord): boolean {
        if (!record.sent || PREPARED_ONLY.has(record.kind) || this.following(record)) return false;
        return this.trace.outcomes.find((one) => one.index === record.action)?.result === "applied";
    }

    /**
     * An accepted response commits the section, stored report or not (Q-14); without a section it drops the stored one
     * (R-01). The attempts before the last request of an action are not known to have succeeded, except the round an
     * automatic Continue is planned from (Q-10).
     */
    private commits(record: RequestRecord): boolean {
        if (!record.sent || PREPARED_ONLY.has(record.kind)) return false;
        return record.report !== undefined || this.following(record)?.kind === "autoContinue";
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
        this.sourcesChanged = false;
        const lifetime = this.trace.sequence.world.assumedCacheMinutes * 60_000;
        const now = facts.repeats?.at ?? record.at;
        this.committedAt = record.at;
        // A schedule ends with the send it was due for, with any new base of the chat or with a cancellation, and with
        // nothing else (guide chat-screen, "Dynamic section compaction"): an update on another connection keeps it.
        const other = this.connections[record.connection === "A" ? "B" : "A"];
        if (other.compact?.when === "expiry" && record.section && facts.newBase) other.compact = null;
        else if (other.compact) {
            const due = other.previous !== null && now - other.previous.at >= lifetime;
            if (other.compact.when === "now" || due) other.compact.sure = false;
            other.compact.across = true;
        }
        // A successful send settles the compaction it was due for, whether or not a new base came of it (Q-14).
        const { compact, previous } = connection;
        if (compact?.when === "expiry" && previous) {
            if (facts.newBase || now - previous.at >= lifetime) connection.compact = null;
            else if (now - connection.since >= lifetime) compact.sure = false;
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
                const undecided =
                    view.undecided || view.optional || (view.item.kind === "memory" && view.item.part === "event");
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
            this.adoptUndecided(connection, views, facts);
        }
        connection.candidate = new Set(
            [...views].flatMap(([id, view]) => {
                const shown = view.active && !view.front ? connection.held.get(id)?.shown : null;
                return shown ? [shown] : [];
            }),
        );
        if (connection.compact?.when === "now") connection.compact = null;
        connection.maybeLost = null;
        connection.front = front;
        connection.chat = this.chatFront(record);
        connection.previous = record;
        connection.since = facts.repeats?.at ?? record.at;
        connection.parsed = facts.parsed;
        connection.history.push({ turn: this.turn, parsed: facts.parsed, held: copyHeld(connection.held) });
    }

    /** Where no rule says what an update tells about an item, what was sent decides what is held from then on. */
    private adoptUndecided(connection: Connection, views: Map<ItemId, View>, { parsed }: RequestFacts) {
        const read = readItems(parsed, this.registry);
        for (const [id, view] of views) {
            if (!view.undecided && !view.optional) continue;
            const held = connection.held.get(id);
            const shown = (read.get(id)?.[0]?.version as Version | undefined) ?? null;
            if (shown === (held?.shown ?? null)) continue;
            const next = held ?? { versions: new Set(), shown: null, changes: -1, gaps: new Map() };
            next.shown = shown;
            next.changes += 1;
            if (shown) next.versions.add(shown);
            connection.held.set(id, next);
        }
    }

    // -- Cache warm requests ----------------------------------------------------------------------------------

    private registerWarm(record: RequestRecord) {
        if (this.trace.sequence.world.format !== "claude" || !this.warming.on) return;
        // A warm request reads the cache up to the last marker (Q-17). A request without one writes no cache, and an
        // answer without cache use leaves the registration before it in place (the sheet's note below Q-22).
        if (!isMarked(record)) return;
        const action = this.trace.sequence.actions[record.action];
        const send = record.kind === "send" && action?.type === "send" ? action : undefined;
        if (send?.reply === "uncached") return;
        const applied = this.trace.outcomes.find((one) => one.index === record.action)?.result === "applied";
        const at = record.at + (send?.takesMs ?? 0);
        const made: Registration = {
            record,
            action: record.action,
            at,
            last: at,
            ended: null,
            tainted: new Map(),
            quiet: true,
            sure:
                applied &&
                !record.fresh &&
                // A reply that only read the cache, or only wrote it, reports cache use like one that did both.
                (action?.type === "reroll" || ["ok", "cacheRead", "cacheWrite"].includes(send?.reply ?? "")),
            demanded: 0,
            warms: 0,
            silent: false,
        };
        this.registrations = made.sure ? [made] : [...this.registrations, made];
    }

    /** The registration a warm request belongs to: the latest one it is the start of, one that still stands first. */
    private registrationOf(record: RequestRecord): Registration | undefined {
        const kept = warmedEntries(record);
        const matching = this.registrations.filter(
            (one) => one.record.url === record.url && extendsSection(kept, one.record.entries),
        );
        return matching.findLast(({ ended }) => !ended) ?? matching.at(-1) ?? this.registrations.at(-1);
    }

    private expectWarm(record: RequestRecord, out: Expectation, facts: RequestFacts) {
        const registered = this.registrationOf(record);
        const forbid = (rule: RuleId, because: number) => {
            out.request = { verdict: "forbidden", rule, because };
        };
        if (!registered) forbid(this.warming.on ? "Q-16" : "Q-20", this.warming.because);
        else {
            facts.registered = registered.record;
            registered.warms += 1;
            if (registered.ended) forbid(registered.ended.rule, registered.ended.because);
            else if (registered.warms > WARM_CALLS_MAX || record.at - registered.last < WARM_SPACING_MS) {
                forbid("Q-16", registered.action);
            }
            registered.last = record.at;
        }
        // Refused, or without a read from the cache: that was the last one, for there is no retry (Q-16).
        const during = this.trace.sequence.actions[record.action];
        if (during?.type === "advance" && during.warm) this.endRegistration("Q-16", record.action);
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
                } else if (item.kind === "lore" && !item.always) {
                    out.may.push({ ...claim, rule: "Q-19", ends: "withdrawal" });
                } else out.may.push({ ...claim, ends: "withdrawal" });
            }
        }
    }

    private isTarget(item: LoreItem): boolean {
        return this.loreItems().some((source) => this.targetsOf(source).includes(item));
    }

    // -- Questions about a past span --------------------------------------------------------------------------

    private expectOoc(record: RequestRecord, out: Expectation, facts: RequestFacts) {
        const anchor = record.anchor ?? this.turn;
        const connection = this.connections[record.connection];
        // The question holds no keyword; what was active is read from the exchanges up to the anchor.
        const views = this.views([]);
        // The question may continue a section the chat committed; what it shares with one of the span is allowed.
        const { history } = connection;
        const continued = history.filter(({ parsed }) => continuesSection(parsed, facts.parsed));
        const shared = continued.at(-1);
        // The entries it shares with a section of the span, byte for byte from the start.
        const own = facts.parsed.entries;
        const common = history
            .filter(({ turn }) => turn <= anchor)
            .map(({ parsed: { entries } }) => {
                const at = entries.findIndex((entry, index) => !extendsSection([entry], own.slice(index)));
                return at < 0 ? entries.length : at;
            });
        const prefix = own.slice(0, Math.max(0, ...common));
        const ofSpan = requestPieces({
            ...record,
            entries: prefix,
            section: { from: 0, to: prefix.length },
            body: null,
        });
        let memory = false;
        let frontMemory = false;
        for (const [id, view] of views) {
            const { item, current } = view;
            const touched = item.touch.because;
            const held = shared?.held.get(id);
            const event = item.kind === "memory" && item.part === "event";
            const direct = !event && (item.kind === "memory" || view.front) && !this.isSource(item);
            for (const version of this.registry.get(id) ?? []) {
                const gone = this.versionWithdrawal(version) ?? view.withdrawn;
                const claim = (rule: RuleId, because = record.action): Claim => ({ version, rule, because });
                if (gone) out.mustNot.push(claim(gone.rule, gone.because));
                else if (view.undecided) out.noRule.push({ version, ...view.undecided });
                // What the writer changed is recorded, not rated (Q-07).
                else if (item.kind === "memory" && item.dropped) {
                    out.may.push({ ...claim("Q-07", item.dropped.because), ends: "withdrawal" });
                } else if (view.optional && version === current) {
                    out.may.push({ ...claim(view.optional.rule, view.optional.because), ends: "withdrawal" });
                } else if (event) {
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
                            if (item.kind === "memory") {
                                memory = true;
                                frontMemory ||= view.front;
                            }
                        }
                    } else if (view.front) out.mustNot.push(claim("Q-06", touched));
                    else if (!held?.versions.has(version)) out.mustNot.push(claim("M-01", touched));
                    else if (held.gaps.has(version)) {
                        out.noRule.push({ version, gap: held.gaps.get(version)!, because: touched });
                    } else out.may.push({ ...claim("M-03", touched), ends: "newBase", place: "section" });
                } else {
                    // The question holds no keyword and a new base takes what is active alone (W-2, L-24): lore stands
                    // here only in what the request shares with a section of the span.
                    const before = this.activations.filter((one) => one.item === id && one.turn <= anchor);
                    if (holdsVersion(ofSpan, version, this.registry, "section")) {
                        out.may.push({ ...claim("Q-04"), ends: "newBase" });
                    } else if (
                        before.length > 0 &&
                        version === current &&
                        !before.some((one) => one.version === version)
                    ) {
                        out.noRule.push({ version, gap: "G24", because: touched });
                    } else out.mustNot.push(claim("Q-04"));
                }
            }
            const rated = !view.withdrawn && !view.undecided && !view.optional && !(event || isDropped(item));
            if (direct && !view.front && rated) {
                const allow = item.created > anchor ? [current!, "absent" as const] : [current!];
                out.reading.push({ item: id, allow, rule: "Q-06" });
            }
        }
        this.expectTitles(views, out, !shared, false);
        if (memory) {
            // A page added after the anchor may be sent in front too, which moves the sentence there.
            const later = [...views.values()].some(
                ({ item, front, active }) => item.kind === "memory" && front && active && item.created > anchor,
            );
            const place = frontMemory ? "front" : later ? undefined : "section";
            out.requiredText.push({ text: PRECEDENCE_SENTENCE, times: 1, rule: "M-30", ...(place && { place }) });
            out.currentPoint = { times: 1, rule: "M-28" };
        }
        // The chat up to the anchor and nothing after it (Q-03). A refused send may have stored its message.
        this.trace.sequence.actions.slice(0, record.action).forEach((action, index) => {
            const applied = this.trace.outcomes.find((one) => one.index === index)?.result === "applied";
            if (!applied) return;
            if (action.type === "send") {
                const text = this.exchanges.find(({ send }) => send === index)?.tag;
                if (text) out.requiredText.push({ text, times: index <= anchor ? 1 : 0, rule: "Q-03" });
            } else if (action.type === "ooc") {
                // The tail: what was asked and answered about the same span before. One without an answer is left out.
                const tail = action.via === "answer" && action.anchor === anchor;
                out.requiredText.push({ text: questionTag(index), times: tail ? 1 : 0, rule: "Q-03" });
            }
        });
        out.requiredText.push({ text: questionTag(record.action), times: 1, rule: "Q-03", place: "end" });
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
        silences: model.silences,
        refusals: model.refusals,
    };
}
