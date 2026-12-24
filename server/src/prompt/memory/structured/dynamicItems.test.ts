// @vitest-environment node
import { describe, expect, it, onTestFinished } from "vitest";
import type { Message } from "../../../../../shared/database.ts";
import type { DynamicCompactionPolicy } from "../../../../../shared/dynamicCompaction.ts";
import { createHypaV3Preset } from "../../../../../shared/hypaV3Presets.ts";
import type { OpenAIChat } from "../../../../../shared/openai.ts";
import {
    type MemoryEvent,
    type MemoryFact,
    type MemoryPage,
    type MemoryPageEntry,
    type MemoryPageHistoryEntry,
    type MemoryRelationship,
    type MemoryThread,
    STRUCTURED_MEMORY_LIMITS,
    type StructuredMemoryPageTool,
} from "../../../../../shared/structuredMemory.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../../../data/kinds.ts";
import { messageSourceHash } from "../../../data/memoryStore.ts";
import { createResourceStore } from "../../../data/resourceStore.ts";
import { writeMemory } from "../../../tests/memoryFixtures.ts";
import {
    commitDynamicSection,
    composeDynamicSection,
    dynamicItemBlock,
    type DynamicNamedItem,
    type DynamicSection,
    planDynamicSection,
    renderDynamicPatch,
} from "../../dynamicSection.ts";
import type { MemoryTokenizer } from "../host.ts";
import { RULE_HEADER } from "./card.ts";
import {
    isMemoryDynamicItem,
    memoryDynamicPatchLead,
    planMemoryDynamicUpdate,
    renderMemoryDynamicBase,
    shownMemoryTags,
} from "./dynamicItems.ts";
import { applyPageEdit, type EditStamp } from "./edits.ts";
import {
    applyPageTool,
    changeEntry,
    changeRelationship,
    changeSection,
    type PageChanges,
    type PageStamp,
    revertChange,
} from "./pages.ts";
import type { PlacementSnapshot } from "./placementState.ts";
import { reconcileMessageChanges } from "./reconcile.ts";
import { type MemoryRecords, type MemorySelected, readEntries, readMemoryRecords, selectMemory } from "./step.ts";
import { event, harness, page, section } from "./tests/retrieveHarness.ts";

const characters: MemoryTokenizer = { tokenizeChat: async ({ content }) => content.length };
/** No automatic compaction, so a rebuild here is one the memory requires or the test asks for. */
const UNLIMITED: DynamicCompactionPolicy = {
    patchCount: null,
    itemChanges: null,
    stalePercent: null,
    patchTokens: null,
    onCacheExpiry: false,
};

const relationship = (pageId: string, standing: string, provenance: string[] = []): MemoryRelationship => ({
    id: `rel-${pageId}`,
    target: { kind: "page", pageId },
    standing,
    provenance,
    sources: [],
    locked: false,
    updatedAt: 1,
});
const listed = (slot: string, label: string, text: string): MemoryPageEntry => ({
    id: `${slot}-${label}`,
    slot,
    label,
    text,
    pinned: true,
    provenance: [],
    sources: [],
    locked: false,
    updatedAt: 1,
});
const character = (id: string, title: string, fields: Partial<MemoryPage> = {}): MemoryPage =>
    page(id, {
        type: "character",
        title,
        sections: [section("currentState", `${title} waits on the pier`)],
        relationships: [],
        ...fields,
    });
const fact = (id: string, text: string, fields: Partial<MemoryFact> = {}): MemoryFact => ({
    id,
    fact: text,
    visibility: "common",
    holders: [],
    quote: "",
    provenance: [],
    sources: [],
    locked: false,
    updatedAt: 1,
    ...fields,
});

/** Ada with three relationships and one of each other ongoing detail, beside the people she knows. */
const cast = (ada: Partial<MemoryPage> = {}): MemoryPage[] => [
    character("ada", "Ada", {
        relationships: [
            relationship("ben", "Trusts him with the archive key"),
            relationship("cole", "Owes him a favor"),
            relationship("dora", "Avoids her at the market"),
        ],
        entries: [
            listed("goals", "Archive", "Finish the tidal charts"),
            listed("inventory", "Brass key", "Opens the control room"),
            listed("openContinuity", "Promise", "Return the lantern"),
        ],
        ...ada,
    }),
    character("ben", "Ben"),
    character("cole", "Cole"),
    character("dora", "Dora"),
];

let ids = 0;
const newId = () => `new-${(ids += 1)}`;
const byWriter: PageStamp = { eventId: "writer", sources: [], at: 2, newId };
const byPerson: EditStamp = { now: 2, newId };

/** The page after `change`, made by the writer's own functions, so its history says who changed it. */
function written(before: MemoryPage, change: (changes: PageChanges) => void): MemoryPage {
    const changes: PageChanges = new Map();
    change(changes);
    return changes.get(before.id)!.page;
}

/** `shown`: what the prompt's scripts make of the stored `text`. */
type Turn = { id: string; role: "user" | "char"; text: string; shown?: string; disabled?: true };
const OPENING: Turn[] = [
    { id: "u1", role: "user", text: "The harbor bell rings." },
    { id: "a1", role: "char", text: "Ada bars the harbor gate." },
    { id: "u2", role: "user", text: "We walk on." },
    { id: "a2", role: "char", text: "Ben lights the lantern." },
];

const TARGETS = { flow: 0, pages: 8000, events: 0, evidence: 0, threads: 1000 };

/** A chat whose every send selects, updates the section and commits it, as a successful send would. */
function conversation(options: {
    records: Partial<MemoryRecords>;
    turns?: Turn[];
    targets?: Partial<typeof TARGETS>;
    flowEvents?: number;
    maximum?: number;
}) {
    const state = {
        records: {
            events: [],
            threads: [],
            pages: [],
            trash: [] as MemoryPage[],
            facts: [],
            stage: ["ada", "ben", "cole", "dora"],
            ...options.records,
        },
        turns: options.turns ?? OPENING,
        maximum: options.maximum ?? 20_000,
        targets: { ...TARGETS, ...options.targets },
        section: undefined as DynamicSection | undefined,
        placement: undefined as PlacementSnapshot | undefined,
        now: 1_000,
    };
    // Only the messages resemble the query, so a page is found by the stage, a name or a link alone.
    const { host } = harness((text) => (state.turns.some((turn) => turn.text === text) ? [1, 0] : [0, 1]));
    const answerSend = async () => {
        const messages: Message[] = state.turns.map(({ id, role, text, disabled }) => ({
            chatId: id,
            role,
            data: text,
            ...(disabled ? { disabled } : {}),
        }));
        const eligible = messages.filter(({ disabled }) => !disabled);
        const chats: OpenAIChat[] = state.turns
            .filter(({ disabled }) => !disabled)
            .map(({ role, text, shown }) => ({
                role: role === "user" ? "user" : "assistant",
                content: shown ?? text,
            }));
        const { settings } = createHypaV3Preset(
            "Dynamic items",
            {
                budgetMode: "tokens",
                memoryBudgetTokens: state.maximum,
                lookaheadHeadroomTokens: 0,
                extraSummarizationTokens: 0,
                structured: {
                    windowTurns: 1,
                    laneSplit: "manual",
                    flowEvents: options.flowEvents ?? 0,
                    flowKeyLineEvents: 1,
                    laneTargets: state.targets,
                },
            },
            "dynamic-items-test",
        );
        const selected = await selectMemory(
            {
                host: { ...host, db: { ...host.db, maxResponse: 0 } },
                settings,
                tokenizer: characters,
                chats,
                historyStart: 0,
                entries: readEntries(chats, eligible),
                messages,
                currentTokens: 0,
                maxContextTokens: 100_000,
                continueMessageId: undefined,
                tooMuchToken: "TOO_MUCH",
                useDynamicSlot: true,
                placement: { previous: state.placement, now: state.now, policy: { rawBufferMaxTokens: 0 } },
            },
            state.records as MemoryRecords,
        );
        if (selected.type !== "selected") throw new Error(selected.error);
        const selection = selected.dynamic!;
        const answer = await planMemoryDynamicUpdate({
            committed: state.section,
            selection,
            tokenizer: characters,
            maximum: selected.budget.maximum,
        });
        return { selected, selection, answer };
    };
    const send = async (extra: { compact?: boolean } = {}) => {
        const { selected, selection, answer: update } = await answerSend();
        if (update.type !== "update") throw new Error("The required items do not fit");
        const plan = await planDynamicSection({
            committed: state.section,
            ...update,
            render: (items) => renderMemoryDynamicBase(items, { rule: selection.stable === "" }),
            now: state.now,
            ttlMs: 0,
            policy: UNLIMITED,
            countTokens: (text) => text.length,
            ...extra,
        });
        state.section = commitDynamicSection(plan.section, state.now);
        state.placement = selected.placement;
        state.now += 1_000;
        const texts = plan.entries.map(({ content }) => content);
        return { selected, selection, update, plan, texts, sent: texts.join("\n\n") };
    };
    return {
        state,
        send,
        answerSend,
        setPage(changed: MemoryPage) {
            state.records.pages = state.records.pages.map((stored) => (stored.id === changed.id ? changed : stored));
        },
        page: (id: string) => state.records.pages.find((stored) => stored.id === id)!,
        /** Runs the panel's page tool, moving what it trashes out of the pages a send reads. */
        usePageTool(tool: StructuredMemoryPageTool) {
            const { pages, trash } = state.records;
            const { changes } = applyPageTool(
                {
                    page: (id) => [...pages, ...trash].find((stored) => stored.id === id),
                    pages: () => pages,
                    events: () => state.records.events,
                    threads: () => state.records.threads,
                },
                tool,
                byPerson,
            );
            const changed = new Map(changes.pages!.map((stored) => [stored.id, stored]));
            const next = pages.map((stored) => changed.get(stored.id) ?? stored);
            state.records.pages = next.filter(({ trashedAt }) => trashedAt === undefined);
            state.records.trash = [...trash, ...next.filter(({ trashedAt }) => trashedAt !== undefined)];
        },
    };
}
type Sent = Awaited<ReturnType<ReturnType<typeof conversation>["send"]>>;

/** `after` sends all of `before` byte for byte and one more entry, which this returns. */
function addedPatch(before: Sent, after: Sent): string {
    expect(after.plan.action).toBe("append");
    expect(after.texts.slice(0, -1)).toEqual(before.texts);
    return after.texts.at(-1)!;
}

/** The card's own text, which a prompt sends in place of the section where only that fits. */
const cardText = ({ selected: { midTerm, volatile } }: Sent) => `${midTerm?.content}\n${volatile?.content}`;

/** `after` sends exactly what `before` did. */
function expectUnchanged(before: Sent, after: Sent): void {
    expect(after.plan.action).toBe("reuse");
    expect(after.texts).toEqual(before.texts);
}

const eventOf = (id: string, turns: readonly Turn[], sourceId: string, fields: Partial<MemoryEvent> = {}) => {
    const index = turns.findIndex((turn) => turn.id === sourceId);
    const { role, text } = turns[index];
    return event(id, [], {
        title: `Title ${id}`,
        summary: `Summary ${id}`,
        sources: [{ messageId: sourceId, index, hash: messageSourceHash({ role, data: text }) }],
        ...fields,
    });
};

describe("a changed record", () => {
    it("adds only the one relationship that changed, leaving the base and its neighbors as sent", async () => {
        const chat = conversation({ records: { pages: cast() } });
        const first = await chat.send();
        expect(first.texts[0]).toContain("Ongoing details:\n[Ada: relationship with Ben]\nBen: Trusts him");

        chat.setPage(
            written(chat.page("ada"), (changes) =>
                changeRelationship(
                    changes,
                    chat.page("ada"),
                    { target: { kind: "page", pageId: "ben" }, standing: "Suspects he sold the key", kind: "change" },
                    byWriter,
                    chat.state.records.pages,
                    new Map(),
                ),
            ),
        );
        const second = await chat.send();
        const patch = addedPatch(first, second);
        expect(patch).toContain("Updated: [Ada: relationship with Ben]\nBen: Suspects he sold the key");
        for (const neighbor of ["Cole", "Dora", "Finish", "control room", "lantern", "waits", "Trusts"]) {
            expect(patch).not.toContain(neighbor);
        }
        expectUnchanged(second, await chat.send());
    });

    it("adds each ongoing detail apart, and marks removed the one the writer dropped", async () => {
        const chat = conversation({ records: { pages: cast() } });
        const first = await chat.send();
        const goal = { slot: "goals", label: "Archive" };
        chat.setPage(
            written(chat.page("ada"), (changes) =>
                changeEntry(changes, chat.page("ada"), { target: goal, text: null, kind: "delete" }, byWriter),
            ),
        );
        chat.setPage(
            written(chat.page("ada"), (changes) =>
                changeEntry(
                    changes,
                    chat.page("ada"),
                    { target: { slot: "inventory", label: "Lantern" }, text: "Burns whale oil", kind: "create" },
                    byWriter,
                ),
            ),
        );
        const second = await chat.send();
        const patch = addedPatch(first, second);
        expect(patch).toContain("Removed: [Ada: goals: Archive]");
        expect(patch).toContain("Updated: [Ada: inventory: Lantern]\nLantern: Burns whale oil");
        expect(patch).not.toMatch(/Brass|Promise|relationship/);
        expect(second.update.rebuild).toBeUndefined();
    });

    it("follows the scene, a character's state and a thread by their own lines", async () => {
        const scene = page("scene", {
            type: "scene",
            title: "Scene",
            participants: ["ada", "ben"],
            sections: [section("place", "The north quay"), section("time", "Dusk")],
        });
        const thread: MemoryThread = { id: "t1", title: "Find the lost chart", who: [], state: "open" };
        const chat = conversation({ records: { pages: [scene, ...cast()], threads: [thread] } });
        const first = await chat.send();
        expect(first.sent).toContain("Current facts:\n[Scene: present]\nAda, Ben\n[Scene: place]\nThe north quay");
        expect(first.sent).toContain("[Thread: Find the lost chart]\nFind the lost chart (open)");

        chat.setPage({ ...scene, participants: ["ada", "cole"] });
        chat.setPage(
            written(chat.page("ada"), (changes) =>
                changeSection(
                    changes,
                    chat.page("ada"),
                    { heading: "currentState", body: "Ada runs for the gate", kind: "change" },
                    byWriter,
                ),
            ),
        );
        // A thread put on hold leaves the threads lane, yet its state did change.
        chat.state.records.threads = [{ ...thread, state: "paused" }];
        const second = await chat.send();
        const patch = addedPatch(first, second);
        expect(patch).toContain("Updated: [Scene: present]\nAda, Cole");
        expect(patch).toContain("Updated: [Ada: currentState]\nAda runs for the gate");
        expect(patch).toContain("Updated: [Thread: Find the lost chart]\nFind the lost chart (paused)");
        expect(patch).not.toMatch(/north quay|Dusk|relationship/);

        chat.state.records.threads = [];
        const third = await chat.send();
        expect(addedPatch(second, third)).toBe("<Update 2>\nRemoved: [Thread: Find the lost chart]\n</Update 2>");
    });
});

describe("a new turn", () => {
    it("adds its event alone, keeps the current point out of the section, and leaves aging events as sent", async () => {
        const turns: Turn[] = [
            ...OPENING,
            { id: "u3", role: "user", text: "Onward." },
            { id: "a3", role: "char", text: "Cole arrives." },
        ];
        const quote = { text: "Not tonight", speaker: "Ada", messageId: "a2" };
        const chat = conversation({
            // The oldest event has settled into the long-term part, so the next to settle waits here.
            records: { events: [eventOf("e1", turns, "a1"), eventOf("e2", turns, "a2", { keyLines: [quote] })] },
            turns,
            targets: { flow: 4000 },
        });
        const first = await chat.send();
        expect(first.selection.stable).toContain("Title e1");
        expect(first.selection.currentPoint).toBe("Current point: Turn 3.");
        expect(first.sent).toContain('[Turn 2 event]\nTurn 2: (Morning) Title e2: Summary e2 "Not tonight" (Ada)');

        turns.push({ id: "u4", role: "user", text: "Rest." }, { id: "a4", role: "char", text: "Dora waves." });
        chat.state.records.events = [...chat.state.records.events, eventOf("e3", turns, "a3")];
        const second = await chat.send();
        // The older event left the key-line window: the card now says less of it, which is no change to it.
        const card = `${second.selected.volatile!.content}`;
        expect(card).toContain("Turn 2: (Morning) Title e2: Summary e2");
        expect(card).not.toContain("Not tonight");
        expect(second.selected.stagedLongTermTags).toEqual(["[m:flow:e2]"]);
        expect(second.selection.currentPoint).toBe("Current point: Turn 4.");
        const patch = addedPatch(first, second);
        expect(patch).toContain("Updated: [Turn 3 event]\nTurn 3: (Morning) Title e3: Summary e3");
        expect(patch).not.toContain("e2");
        expect(second.sent).not.toContain("Current point");
    });

    it("replaces a title once the whole event is shown, and never goes back to the title", async () => {
        const turns = [...OPENING];
        const chat = conversation({
            // The newest reply is still in the window, so flow lists its event by title alone.
            records: { events: [eventOf("e2", turns, "a2")] },
            turns,
            targets: { flow: 4000 },
            flowEvents: 3,
        });
        const first = await chat.send();
        expect(first.sent).toContain("[Turn 2 event]\nTurn 2: Title e2");
        expect(first.sent).not.toContain("Summary e2");

        turns.push({ id: "u3", role: "user", text: "Onward." }, { id: "a3", role: "char", text: "Cole arrives." });
        const second = await chat.send();
        expect(addedPatch(first, second)).toContain("[Turn 2 event]\nTurn 2: (Morning) Title e2: Summary e2");

        turns.splice(-2);
        const third = await chat.send();
        expect(third.selected.volatile!.content).not.toContain("Summary e2");
        expectUnchanged(second, third);
    });
});

describe("a search result", () => {
    it("is one item with the recent event it repeats, whichever lane brings it", async () => {
        const turns = [...OPENING];
        // The summary repeats a message, so it resembles the query as the messages do.
        const found = eventOf("e1", turns, "a1", { summary: OPENING[0].text });
        const chat = conversation({ records: { events: [found] }, turns, targets: { events: 4000 } });
        const first = await chat.send();
        expect(first.selected.items).toMatchObject([{ lane: "events", id: "e1" }]);
        expect(first.sent).toContain("Earlier events:\n[Turn 1 event]\nTurn 1: (Morning) Title e1: The harbor");
        chat.state.targets = { ...TARGETS, flow: 4000 };
        const second = await chat.send();
        expect(second.selected.items).toMatchObject([{ lane: "flow", id: "e1" }]);
        expectUnchanged(first, second);
    });

    it("keeps its place when only its rank changes", async () => {
        const places = ["harbor", "market", "tower"].map((id, index) =>
            page(id, { title: id, sections: [section("overview", `${id} stones`, index + 1)], type: "location" }),
        );
        const chat = conversation({ records: { pages: places, stage: places.map(({ id }) => id) } });
        const first = await chat.send();
        const order = (sent: Sent) => sent.selection.pieces.map(({ item }) => item.label);
        expect(order(first)).toEqual(["tower: overview", "market: overview", "harbor: overview"]);

        chat.state.placement = undefined;
        chat.setPage({ ...places[0], sections: [{ ...places[0].sections[0], updatedAt: 9 }] });
        const second = await chat.send();
        expect(order(second)).toEqual(["harbor: overview", "tower: overview", "market: overview"]);
        expectUnchanged(first, second);
    });

    it("stays while a search passes it over, and its unchanged return adds nothing", async () => {
        const chat = conversation({ records: { pages: cast() } });
        const first = await chat.send();
        chat.state.records.stage = ["ada", "ben"];
        const away = await chat.send();
        expect(`${away.selected.midTerm!.content}`).not.toContain("Cole");
        expectUnchanged(first, away);
        chat.state.records.stage = ["ada", "ben", "cole", "dora"];
        const back = await chat.send();
        expect(`${back.selected.midTerm!.content}`).toContain("Cole");
        expectUnchanged(first, back);
    });

    it("says what changed or ended while it was passed over", async () => {
        const chat = conversation({ records: { pages: cast() } });
        const first = await chat.send();
        chat.state.records.stage = ["ada", "ben"];
        for (const [pageId, standing] of [
            ["cole", "Repaid him in full"],
            ["dora", null],
        ] as const) {
            chat.setPage(
                written(chat.page("ada"), (changes) =>
                    changeRelationship(
                        changes,
                        chat.page("ada"),
                        { target: { kind: "page", pageId }, standing, kind: standing ? "change" : "delete" },
                        byWriter,
                        chat.state.records.pages,
                        new Map(),
                    ),
                ),
            );
        }
        const second = await chat.send();
        expect(`${second.selected.midTerm!.content}`).not.toMatch(/Cole|Dora/);
        const patch = addedPatch(first, second);
        expect(patch).toContain("Updated: [Ada: relationship with Cole]\nCole: Repaid him in full");
        expect(patch).toContain("Removed: [Ada: relationship with Dora]");
        chat.state.records.stage = ["ada", "ben", "cole", "dora"];
        expectUnchanged(second, await chat.send());
    });

    it("quotes a message once per excerpt, however often a search finds it", async () => {
        const turns: Turn[] = [
            { id: "u1", role: "user", text: "Tell me about the lighthouse keeper." },
            { id: "a1", role: "char", text: "The lighthouse keeper hid a silver compass." },
            { id: "u2", role: "user", text: "The silver compass, where is the lighthouse keeper?" },
            { id: "a2", role: "char", text: "Nobody knows." },
        ];
        const chat = conversation({
            records: { events: [eventOf("e1", turns, "a1")] },
            turns,
            targets: { evidence: 4000 },
        });
        const first = await chat.send();
        expect(first.sent).toContain('[Original message]\ncharacter: "The lighthouse keeper hid a silver compass."');
        const asked = turns[2];
        turns[2] = { ...asked, text: "Goodnight then." };
        const away = await chat.send();
        expect(away.selected.items.filter(({ lane }) => lane === "evidence")).toEqual([]);
        expectUnchanged(first, away);
        turns[2] = asked;
        const back = await chat.send();
        expect(back.selected.items.filter(({ lane }) => lane === "evidence")).toHaveLength(1);
        expectUnchanged(first, back);
    });
});

describe("text that may not be sent again", () => {
    const secret = fact("f1", "The gate code is nine", {
        visibility: "secret",
        holders: [{ pageId: "ada", stance: "knows" }],
    });
    const turns = OPENING;
    const cases: {
        name: string;
        records?: Partial<MemoryRecords>;
        targets?: Partial<typeof TARGETS>;
        withdraw: (chat: ReturnType<typeof conversation>) => void;
        gone: string;
    }[] = [
        {
            name: "a relationship a person deleted",
            withdraw: (chat) =>
                chat.setPage(
                    applyPageEdit(
                        chat.page("ada"),
                        { kind: "relationshipDelete", pageId: "ada", relationshipId: "rel-ben" },
                        byPerson,
                    )!,
                ),
            gone: "Trusts him",
        },
        {
            name: "a list entry a person deleted",
            withdraw: (chat) =>
                chat.setPage(
                    applyPageEdit(
                        chat.page("ada"),
                        { kind: "entryDelete", pageId: "ada", entryId: "goals-Archive" },
                        byPerson,
                    )!,
                ),
            gone: "tidal charts",
        },
        {
            name: "a section a person deleted",
            withdraw: (chat) =>
                chat.setPage(
                    applyPageEdit(
                        chat.page("cole"),
                        { kind: "sectionDelete", pageId: "cole", heading: "currentState" },
                        byPerson,
                    )!,
                ),
            gone: "Cole waits",
        },
        {
            name: "a relationship hidden by its mark",
            withdraw: (chat) => {
                const ada = chat.page("ada");
                const [ben, ...others] = ada.relationships!;
                chat.setPage({ ...ada, relationships: [{ ...ben, suppressed: true }, ...others] });
            },
            gone: "Trusts him",
        },
        {
            name: "a page set to never, on another page's line too",
            withdraw: (chat) => chat.setPage({ ...chat.page("ben"), contextMode: "never" }),
            gone: "Ben",
        },
        {
            name: "a page moved to the trash",
            withdraw: (chat) => chat.usePageTool({ kind: "trash", pageId: "dora" }),
            gone: "Dora",
        },
        {
            name: "a common fact made secret, with its holder away",
            records: { facts: [{ ...secret, visibility: "common", subjectPageId: "ben" }] },
            withdraw: (chat) => {
                chat.state.records.facts = [secret];
                chat.state.records.stage = [];
            },
            gone: "gate code",
        },
        {
            name: "a secret a person hid",
            records: { facts: [secret] },
            withdraw: (chat) => {
                chat.state.records.facts = [{ ...secret, suppressed: true }];
            },
            gone: "gate code",
        },
        {
            name: "an event taken back",
            records: { events: [eventOf("e1", turns, "a1")] },
            targets: { flow: 4000 },
            withdraw: (chat) => {
                chat.state.records.events = chat.state.records.events.map((e) => ({ ...e, status: "retracted" }));
            },
            gone: "Summary e1",
        },
        {
            name: "an event whose message was edited",
            records: { events: [eventOf("e1", turns, "a1")] },
            targets: { flow: 4000 },
            withdraw: (chat) => {
                chat.state.turns = turns.map((turn) => (turn.id === "a1" ? { ...turn, text: "Nothing." } : turn));
            },
            gone: "Summary e1",
        },
        {
            name: "an event whose message was disabled",
            records: { events: [eventOf("e1", turns, "a1")] },
            targets: { flow: 4000 },
            withdraw: (chat) => {
                chat.state.turns = turns.map((turn) => (turn.id === "a1" ? { ...turn, disabled: true } : turn));
            },
            gone: "Summary e1",
        },
    ];

    it.each(cases)("needs a new base without $name", async ({ records, targets, withdraw, gone }) => {
        const chat = conversation({ records: { pages: cast(), ...records }, targets });
        const first = await chat.send();
        expect(first.sent).toContain(gone);
        withdraw(chat);
        const second = await chat.send();
        expect(second.update.rebuild).toBe("revoked");
        expect(second.plan).toMatchObject({ action: "rebuild", reason: "revoked" });
        expect(second.sent).not.toContain(gone);
        expect(JSON.stringify(second.plan.section)).not.toContain(gone);
        // The new base rests on nothing withdrawn, so the next send stands on it.
        expectUnchanged(second, await chat.send());
    });

    /** A chat that quotes its second message, `text`, which left the prompt under the event e1. */
    const quoting = (text = "The lighthouse keeper hid a silver compass.") => {
        const said: Turn[] = [
            { id: "u1", role: "user", text: "Tell me about the lighthouse keeper." },
            { id: "a1", role: "char", text },
            { id: "u2", role: "user", text: "The silver compass, where is the lighthouse keeper?" },
            { id: "a2", role: "char", text: "Nobody knows." },
        ];
        const events = [eventOf("e1", said, "a1")];
        return { said, chat: conversation({ records: { events }, turns: said, targets: { evidence: 4000 } }) };
    };

    it("leaves out a quoted message whose text a person changed", async () => {
        const { said, chat } = quoting();
        expect((await chat.send()).sent).toContain("silver compass");
        said[2] = { ...said[2], text: "Goodnight then." };
        said[1] = { ...said[1], text: "The keeper left." };
        const second = await chat.send();
        expect(second.update.rebuild).toBe("revoked");
        expect(second.sent).not.toContain("silver compass");
    });

    // The writer reads a message without its markup, but a quotation shows it.
    it.each([
        {
            edited: "a comment",
            before: "The lighthouse keeper hid <!-- under SecretOld --> a silver compass.",
            after: "The lighthouse keeper hid  a silver compass.",
        },
        {
            edited: "a comment at the end",
            before: "The lighthouse keeper hid a silver compass. <!-- mood: SecretOld -->",
            after: "The lighthouse keeper hid a silver compass.",
        },
        {
            edited: "a tag",
            before: 'The lighthouse keeper hid a <i title="SecretOld">silver</i> compass.',
            after: "The lighthouse keeper hid a <i>silver</i> compass.",
        },
        {
            edited: "angle brackets that are no HTML",
            before: "The lighthouse keeper <whispers SecretOld> hid a silver compass.",
            after: "The lighthouse keeper <whispers> hid a silver compass.",
        },
    ])("leaves out a quotation once a person took text out of $edited in its message", async ({ before, after }) => {
        const { said, chat } = quoting(before);
        expect((await chat.send()).sent).toContain("SecretOld");
        said[1] = { ...said[1], text: after };
        const second = await chat.send();
        expect(second.sent).not.toContain("SecretOld");
        expect(second.plan).toMatchObject({ action: "rebuild", reason: "revoked" });
        expectUnchanged(second, await chat.send());
    });

    it("keeps a quotation of an unchanged message, its event taken back or a script cutting it since", async () => {
        const { said, chat } = quoting();
        const first = await chat.send();
        expect(first.sent).toContain("hid a silver compass");
        said[1] = { ...said[1], shown: "The lighthouse keeper hid a compass." };
        const cut = await chat.send();
        expect(addedPatch(first, cut)).toContain('character: "The lighthouse keeper hid a compass."');
        chat.state.records.events = chat.state.records.events.map((e) => ({ ...e, status: "retracted" }));
        expectUnchanged(cut, await chat.send());
    });

    it("covers the versions a patch replaced and the records it marked removed", async () => {
        // Ben's page says nothing of its own, so only Ada's line ever named him.
        const pages = cast().map((stored) => (stored.id === "ben" ? { ...stored, sections: [] } : stored));
        const chat = conversation({ records: { pages } });
        await chat.send();
        const change = (standing: string | null) =>
            chat.setPage(
                written(chat.page("ada"), (changes) =>
                    changeRelationship(
                        changes,
                        chat.page("ada"),
                        { target: { kind: "page", pageId: "ben" }, standing, kind: standing ? "change" : "delete" },
                        byWriter,
                        chat.state.records.pages,
                        new Map(),
                    ),
                ),
            );
        change("Suspects he sold the key");
        await chat.send();
        change(null);
        const removed = await chat.send();
        expect(removed.texts.at(-1)).toContain("Removed: [Ada: relationship with Ben]");
        expect(removed.sent).toContain("Trusts him with the archive key");
        // The removal was the writer's when it was marked, however little of the history is left to say so.
        chat.setPage({ ...chat.page("ada"), history: [] });
        expectUnchanged(removed, await chat.send());

        chat.setPage({ ...chat.page("ben"), contextMode: "never" });
        const second = await chat.send();
        expect(second.update.rebuild).toBe("revoked");
        expect(second.sent).not.toMatch(/Trusts him|Suspects he|Ben/);
    });

    /** The writer changed `heading` last, so what is missing there can look like its own removal. */
    const changedByWriter = (heading: string): MemoryPage["history"] => [
        { id: "h1", heading, before: null, kind: "change", highlighted: false, eventId: "writer", at: 1 },
    ];
    /** Ada with one legacy relationships section of `lines`, the target pages as given. */
    const legacyCast = (lines: string[], targets: MemoryPage[]): MemoryPage[] => {
        const ada = character("ada", "Ada", {
            sections: [section("relationships", lines.join("\n"))],
            history: changedByWriter("relationships"),
        });
        delete ada.relationships;
        return [ada, ...targets];
    };

    it.each([
        { line: "Ben: SecretOld", aliases: [] },
        { line: "Captain Vale: SecretOld", aliases: ["Captain Vale"] },
        { line: "Old Ben of the docks: SecretOld", aliases: [] },
        // No name before a colon, and Ben past the words that would stand for one.
        { line: "SecretOld, and has quietly admired from afar for years, Ben", aliases: [] },
    ])("keeps a hidden page's legacy relationship out of every later send: $line", async ({ line, aliases }) => {
        const chat = conversation({
            records: {
                pages: legacyCast(
                    [line, "Cole: Visible"],
                    [character("ben", "Ben", { aliases, sections: [] }), character("cole", "Cole")],
                ),
            },
        });
        expect((await chat.send()).sent).toContain("SecretOld");
        chat.setPage({ ...chat.page("ben"), contextMode: "never" });
        const hidden = await chat.send();
        expect(hidden.update.rebuild).toBe("revoked");
        const next = await chat.send();
        expectUnchanged(hidden, next);
        for (const result of [hidden, next]) {
            expect(JSON.stringify([result.sent, result.update, cardText(result)])).not.toMatch(/SecretOld|Ben|Vale/);
            expect(result.sent).toContain("[Ada: relationship with Cole]\nCole: Visible");
            expect(cardText(result)).toContain("Ada | relationships: Cole: Visible");
        }
    });

    it("leaves out what a legacy section said before, however many lines that takes", async () => {
        const lines = ["Cole: Visible", "(was: Ben: SecretOld", "Cole: SecretOld)", "Dora: Visible too"];
        const chat = conversation({
            records: { pages: legacyCast(lines, [character("ben", "Ben", { contextMode: "never" })]) },
        });
        const first = await chat.send();
        expect(`${first.sent}\n${cardText(first)}`).not.toMatch(/SecretOld|Ben|was:/);
        expect(first.sent).toContain("[Ada: relationship with Cole]\nCole: Visible\n");
        expect(cardText(first)).toContain("Ada | relationships: Cole: Visible Dora: Visible too");
        // Nor is it read as a change once the page is no longer selected.
        chat.state.targets = { ...chat.state.targets, pages: 0 };
        const next = await chat.send();
        expect(cardText(next)).not.toContain("Ada");
        expectUnchanged(first, next);
    });

    it("leaves out a legacy relationship once its name becomes a hidden page's", async () => {
        const chat = conversation({
            records: { pages: legacyCast(["Ben: SecretOld", "Cole: Visible"], [character("cole", "Cole")]) },
        });
        expect((await chat.send()).sent).toContain("Ben: SecretOld");
        chat.state.records.pages = [...chat.state.records.pages, character("ben", "Ben", { contextMode: "never" })];
        const hidden = await chat.send();
        expect(hidden.update.rebuild).toBe("revoked");
        expect(`${hidden.sent}\n${cardText(hidden)}`).not.toContain("SecretOld");
        expect(hidden.sent).toContain("Cole: Visible");
    });

    /** Knows its target by name alone, as a record written before the target had a page does. */
    const byName = (name: string, standing: string): MemoryRelationship => ({
        ...relationship(name, standing),
        target: { kind: "name", name },
    });

    it("leaves out a relationship record that knows a hidden page by name alone", async () => {
        const chat = conversation({
            records: {
                pages: [
                    character("ada", "Ada", { relationships: [byName("Ben", "SecretOld"), byName("Lantern", "Hers")] }),
                    character("ben", "Ben", { sections: [] }),
                ],
            },
        });
        expect((await chat.send()).sent).toContain("Ben: SecretOld");
        chat.setPage({ ...chat.page("ben"), contextMode: "never" });
        const hidden = await chat.send();
        expect(hidden.update.rebuild).toBe("revoked");
        expect(`${hidden.sent}\n${cardText(hidden)}`).not.toMatch(/SecretOld|Ben/);
        expect(hidden.sent).toContain("Lantern: Hers");
        expect(cardText(hidden)).toContain("Lantern: Hers");
        expectUnchanged(hidden, await chat.send());
    });

    describe("of a page moved to the trash", () => {
        const named = {
            "a legacy line": () => legacyCast(["Ben: SecretOld", "Cole: Visible"], []),
            "a record with a name alone": () => [
                character("ada", "Ada", { relationships: [byName("Ben", "SecretOld"), byName("Cole", "Visible")] }),
            ],
        };
        // A record with a name alone is selected while a recent message says the name.
        const told: Turn[] = [
            ...OPENING,
            { id: "u3", role: "user", text: "Onward." },
            { id: "a3", role: "char", text: "Cole arrives." },
        ];
        const withBen = (ada: MemoryPage[], ben: Partial<MemoryPage> = {}) =>
            conversation({
                records: { pages: [...ada, character("ben", "Ben", { sections: [], ...ben })] },
                turns: told,
            });
        /** Any other change of the chat, so that the next send has a patch to add. */
        const moveAda = (chat: ReturnType<typeof conversation>) =>
            chat.setPage({ ...chat.page("ada"), entries: [listed("goals", "Archive", "Finish the tidal charts")] });

        it.each(Object.entries(named))("keeps what `never` hid out of patches and new bases: %s", async (_, ada) => {
            const chat = withBen(ada());
            expect((await chat.send()).sent).toContain("Ben: SecretOld");
            chat.setPage({ ...chat.page("ben"), contextMode: "never" });
            const hidden = await chat.send();
            expect(hidden.update.rebuild).toBe("revoked");

            chat.usePageTool({ kind: "trash", pageId: "ben" });
            expectUnchanged(hidden, await chat.send());
            moveAda(chat);
            const patched = await chat.send();
            expect(addedPatch(hidden, patched)).toContain("tidal charts");
            const compacted = await chat.send({ compact: true });
            expect(compacted.plan.action).toBe("rebuild");
            // The writer can give a new page the name; what the old one hid stays hidden.
            chat.state.records.pages = [...chat.state.records.pages, character("ben-2", "Ben", { sections: [] })];
            const renewed = await chat.send();
            for (const result of [patched, compacted, renewed]) {
                const { sent, update } = result;
                expect(JSON.stringify([sent, update, cardText(result)])).not.toMatch(/SecretOld|Ben/);
                expect(sent).toContain("[Ada: relationship with Cole]\nCole: Visible");
            }
        });

        it.each(Object.entries(named))("takes back its names with it: %s", async (_, ada) => {
            const chat = withBen(ada());
            await chat.send();
            chat.usePageTool({ kind: "trash", pageId: "ben" });
            const second = await chat.send();
            expect(second.update.rebuild).toBe("revoked");
            expect(`${second.sent}\n${cardText(second)}`).not.toMatch(/SecretOld|Ben/);
            expect(second.sent).toContain("Cole: Visible");
            expect(cardText(second)).toContain("Cole: Visible");
            expectUnchanged(second, await chat.send());
        });

        it.each<{ name: string; trashed: Partial<MemoryPage>; live: string; lines: string[]; kept: string[] }>([
            {
                name: "the page beside it in one line",
                trashed: { title: "Ben" },
                live: "Cole",
                lines: ["Ben and Cole: SecretOld", "Cole and Ben, SecretOld", "Cole: Visible"],
                kept: ["Cole: Visible"],
            },
            {
                name: "a page whose longer name holds it",
                trashed: { title: "Ben" },
                live: "Ben Carter",
                lines: ["Ben: SecretOld", "Ben and Ben Carter: SecretOld", "Ben Carter: Visible"],
                kept: ["Ben Carter: Visible"],
            },
            {
                // The first 48 characters, which stand for the missing name, end within the longer one.
                name: "a page named late in a line without a colon",
                trashed: { title: "Ben" },
                live: "Ben Carter",
                lines: ["Ben: SecretOld", "Someone who watches the lamps at night is Ben Carter"],
                kept: ["Someone who watches the lamps at night is Ben Carter"],
            },
            {
                name: "a page whose name it holds",
                trashed: { title: "Ben Carter" },
                live: "Ben",
                lines: ["Ben Carter: SecretOld", "Ben: Visible"],
                kept: ["Ben: Visible"],
            },
            {
                name: "a page that took one of its names",
                trashed: { title: "Ben", aliases: ["Captain Vale"] },
                live: "ben",
                lines: ["Captain Vale: SecretOld", "Ben: Visible"],
                kept: ["Ben: Visible"],
            },
        ])("judges each name apart from $name", async ({ trashed, live, lines, kept }) => {
            const chat = conversation({
                records: {
                    pages: legacyCast(lines, [
                        character("gone", trashed.title!, { sections: [], ...trashed }),
                        character("cole", live, { sections: [] }),
                    ]),
                },
            });
            expect((await chat.send()).sent).toContain("SecretOld");
            chat.usePageTool({ kind: "trash", pageId: "gone" });
            const second = await chat.send();
            expect(second.update.rebuild).toBe("revoked");
            const relationships = second.plan.section.base.items.filter(({ label }) => /relationship/.test(label));
            expect(relationships.map(({ text }) => text)).toEqual(kept);
            expect(cardText(second)).toContain(`Ada | relationships: ${kept.join(" ")}\n`);
            expectUnchanged(second, await chat.send());
        });

        it("leaves a name to the page a merge gave it to, beside another page's too", async () => {
            const chat = conversation({
                records: {
                    pages: legacyCast(
                        ["Ben: Visible", "Ben and Cole: Close"],
                        [
                            character("ben", "Ben", { sections: [] }),
                            character("benjamin", "Benjamin Vale", { sections: [] }),
                            character("cole", "Cole", { sections: [] }),
                        ],
                    ),
                },
            });
            await chat.send();
            chat.usePageTool({ kind: "merge", sourceId: "ben", targetId: "benjamin" });
            expect(chat.state.records.trash).toMatchObject([{ id: "ben" }]);
            const merged = await chat.send();
            expect(merged.sent).toContain("Ben: Visible");
            expect(merged.sent).toContain("Ben and Cole: Close");
        });

        /** What the writer leaves on a page it makes for `eventId`. */
        const madeBy = (eventId: string): MemoryPage["history"] => [
            { ...changedByWriter("")[0], heading: null, kind: "create", eventId },
        ];

        it("takes back no less once the event that made the page is retracted", async () => {
            const chat = withBen(named["a legacy line"](), { history: madeBy("e2") });
            const making = eventOf("e2", told, "a2");
            chat.state.records.events = [making];
            await chat.send();
            chat.usePageTool({ kind: "trash", pageId: "ben" });
            const trashed = await chat.send();
            expect(trashed.update.rebuild).toBe("revoked");
            chat.state.records.events = [{ ...making, status: "retracted" }];
            const retracted = await chat.send();
            const compacted = await chat.send({ compact: true });
            for (const { sent } of [trashed, retracted, compacted]) {
                expect(sent).not.toMatch(/SecretOld|Ben/);
                expect(sent).toContain("Cole: Visible");
            }
        });

        it("counts a page a deletion of messages trashed the same, until a page has the name again", async () => {
            const chat = withBen(named["a legacy line"](), { history: madeBy("e3") });
            chat.state.records.events = [eventOf("e3", told, "a3")];
            const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
            const store = createResourceStore({ file: ":memory:", kinds });
            onTestFinished(() => store.close());
            const created = { name: "K", note: "", localLore: [], message: [] };
            store.applyChanges({
                ops: [{ kind: kinds.get("characters")!, id: "c", baseRevision: null, data: { chaId: "c" } }],
                chats: [{ characterId: "c", chatId: "k", baseRevision: null, ops: [{ op: "create", chat: created }] }],
            });
            const { pages, events } = chat.state.records;
            writeMemory(store, "c", "k", { pages, events });
            await chat.send();

            reconcileMessageChanges(store, {
                epoch: store.epoch(),
                characterId: "c",
                id: "k",
                rewritten: [],
                retracted: ["u3", "a3"],
            });
            chat.state.turns = told.slice(0, -2);
            Object.assign(chat.state.records, readMemoryRecords(store, "c", "k"), { stage: ["ada", "ben"] });
            expect(chat.state.records.trash).toMatchObject([{ id: "ben" }]);
            const rewound = await chat.send();
            expect(rewound.update.rebuild).toBe("revoked");
            expect(rewound.sent).not.toMatch(/SecretOld|Ben/);
            expect(rewound.sent).toContain("Cole: Visible");

            chat.state.records.pages = [...chat.state.records.pages, character("ben-2", "Ben", { sections: [] })];
            expect(addedPatch(rewound, await chat.send())).toContain("[Ada: relationship with Ben]\nBen: SecretOld");
        });
    });

    describe("after several changes between two sends", () => {
        const heading = "currentState";
        const about = { pageId: "ada", heading } as const;
        type Step = (ada: MemoryPage) => MemoryPage;
        const personDeletes: Step = (ada) => applyPageEdit(ada, { kind: "sectionDelete", ...about }, byPerson)!;
        const personAdds =
            (body: string): Step =>
            (ada) =>
                applyPageEdit(ada, { kind: "sectionAdd", ...about, body }, byPerson)!;
        const personRewords =
            (body: string): Step =>
            (ada) =>
                applyPageEdit(ada, { kind: "section", ...about, body }, byPerson)!;
        const writerWrites =
            (body: string | null): Step =>
            (ada) =>
                written(ada, (changes) =>
                    changeSection(changes, ada, { heading, body, kind: body === null ? "delete" : "change" }, byWriter),
                );
        const hidden: Step = (ada) => ({
            ...ada,
            sections: ada.sections.map((stored) => ({ ...stored, suppressed: true })),
        });
        const personReverts: Step = (ada) => revertChange(ada, ada.history.at(-1)!.id, byPerson)!.page;
        /** Ada's one section, as the writer made it, on a page whose history starts with `history`. */
        const started = (history: MemoryPageHistoryEntry[] = []) => {
            const ada = character("ada", "Ada", { sections: [], history });
            return conversation({ records: { pages: [writerWrites("SecretOld")(ada)] } });
        };
        const run = (chat: ReturnType<typeof conversation>, steps: readonly Step[]) =>
            chat.setPage(steps.reduce((ada, step) => step(ada), chat.page("ada")));

        it.each<{ name: string; steps: Step[] }>([
            { name: "deleted by a person, who wrote another", steps: [personDeletes, personAdds("NewPublic")] },
            {
                name: "deleted by a person, the writer writing another",
                steps: [personDeletes, writerWrites("NewPublic")],
            },
            {
                name: "deleted by a person, what replaced it changed since",
                steps: [personDeletes, personAdds("Interim"), writerWrites("NewPublic")],
            },
            {
                name: "reworded before the person deleted it",
                steps: [personRewords("Interim"), personDeletes, personAdds("NewPublic")],
            },
            { name: "whose creation a person reverted", steps: [personReverts, personAdds("NewPublic")] },
            {
                name: "hidden, then dropped and written anew by the writer",
                steps: [hidden, writerWrites(null), writerWrites("NewPublic")],
            },
        ])("drops a section $name", async ({ steps }) => {
            const chat = started();
            expect((await chat.send()).sent).toContain("[Ada: currentState]\nSecretOld");
            run(chat, steps);
            const second = await chat.send();
            expect(second.update.rebuild).toBe("revoked");
            expect(JSON.stringify(second.plan.section)).not.toMatch(/SecretOld|Interim/);
            expect(second.sent).toContain("[Ada: currentState]\nNewPublic");
            expectUnchanged(second, await chat.send());
        });

        it.each<{ name: string; steps: Step[] }>([
            { name: "a person reworded", steps: [personRewords("NewPublic")] },
            { name: "a person reworded twice", steps: [personRewords("Interim"), personRewords("NewPublic")] },
            {
                name: "the writer dropped, a person writing another",
                steps: [writerWrites(null), personAdds("NewPublic")],
            },
            { name: "the writer changed, then a person", steps: [writerWrites("Interim"), personRewords("NewPublic")] },
        ])("patches a section $name", async ({ steps }) => {
            const chat = started();
            const first = await chat.send();
            run(chat, steps);
            const patch = addedPatch(first, await chat.send());
            expect(patch).toContain("Updated: [Ada: currentState]\nNewPublic");
        });

        it("patches a section whose text a person had deleted and written again before it was sent", async () => {
            const chat = started();
            run(chat, [personDeletes, personAdds("SecretOld")]);
            const first = await chat.send();
            run(chat, [writerWrites("NewPublic")]);
            expect(addedPatch(first, await chat.send())).toContain("[Ada: currentState]\nNewPublic");
        });

        it("drops a section a person deleted although the writer dropped the last one there", async () => {
            const chat = started();
            await chat.send();
            run(chat, [personDeletes, writerWrites("Interim"), writerWrites(null)]);
            const second = await chat.send();
            expect(second.update.rebuild).toBe("revoked");
            expect(second.sent).not.toMatch(/SecretOld|Interim/);
        });

        /** As much history of other headings as a page keeps, so this one's changes soon push out its older ones. */
        const filler = Array.from({ length: STRUCTURED_MEMORY_LIMITS.pageHistoryEntries }, (_, index) => ({
            ...changedByWriter(`Heading ${Math.floor(index / STRUCTURED_MEMORY_LIMITS.pageHistoryMinPerTarget)}`)[0],
            id: `filler-${index}`,
        }));

        it("needs a new base only while the bounded history cannot say what became of the newest text", async () => {
            const chat = started(filler);
            let last = await chat.send();
            // One change a send: the history soon loses the first ones, yet each was judged when it came.
            for (const body of ["One", "Two", "Three", "Four"]) {
                run(chat, [writerWrites(body)]);
                const next = await chat.send();
                expect(addedPatch(last, next)).toContain(`[Ada: currentState]\n${body}`);
                last = next;
            }
            const kept = chat.page("ada").history.map(({ before }) => before?.body);
            expect(kept).not.toContain("One");
            // Several changes between two sends push out the one that replaced the text last sent.
            run(chat, [personDeletes, personAdds("Five"), writerWrites("Six"), writerWrites("Seven")]);
            expect(chat.page("ada").history.map(({ before }) => before?.body)).not.toContain("Four");
            const lost = await chat.send();
            expect(lost.update.rebuild).toBe("revoked");
            expect(lost.sent).toContain("[Ada: currentState]\nSeven");
            expect(lost.sent).not.toMatch(/Four|SecretOld/);
        });

        it("needs a new base when the history lost what followed a merge that replaced the text", async () => {
            const chat = started(filler);
            chat.state.records.pages.push(character("ada-2", "Ada Vale", { sections: [section(heading, "Interim")] }));
            await chat.send();
            chat.usePageTool({ kind: "merge", sourceId: "ada-2", targetId: "ada" });
            run(chat, [personDeletes, personAdds("One"), writerWrites("Two"), writerWrites("NewPublic")]);
            const kept = chat.page("ada").history.filter((change) => change.heading === heading);
            expect(kept.map(({ kind, before }) => [kind, before?.body])).toEqual([
                ["merge", "SecretOld"],
                ["change", "One"],
                ["change", "Two"],
            ]);
            const second = await chat.send();
            expect(second.update.rebuild).toBe("revoked");
            expect(second.sent).toContain("[Ada: currentState]\nNewPublic");
            expect(second.sent).not.toMatch(/SecretOld|Interim/);
        });

        it("drops a legacy relationship a person took out, whatever the writer changed beside it", async () => {
            const relationships = { pageId: "ada", heading: "relationships" } as const;
            const rewritten = (ada: MemoryPage, body: string) =>
                written(ada, (changes) =>
                    changeSection(changes, ada, { heading: "relationships", body, kind: "change" }, byWriter),
                );
            const chat = conversation({
                records: { pages: legacyCast(["Ben: SecretOld", "Cole: Visible"], [character("cole", "Cole")]) },
            });
            await chat.send();
            chat.setPage(
                rewritten(
                    applyPageEdit(
                        chat.page("ada"),
                        { kind: "section", ...relationships, body: "Cole: Visible" },
                        byPerson,
                    )!,
                    "Cole: Trusted",
                ),
            );
            const second = await chat.send();
            expect(second.update.rebuild).toBe("revoked");
            expect(second.sent).not.toMatch(/SecretOld|Ben/);
            expect(second.sent).toContain("Cole: Trusted");

            // The other way round, the writer's removal stays a patch though a person edited the section last.
            chat.setPage(
                applyPageEdit(
                    rewritten(rewritten(chat.page("ada"), "Cole: Trusted\nDora: Rival"), "Dora: Rival"),
                    { kind: "section", ...relationships, body: "Dora: Old rival" },
                    byPerson,
                )!,
            );
            const patch = addedPatch(second, await chat.send());
            expect(patch).toContain("Removed: [Ada: relationship with Cole]");
            expect(patch).toContain("Dora: Old rival");
        });

        it.each([
            { record: "relationship", how: "deleted it" },
            { record: "relationship", how: "undid its creation too" },
            { record: "list entry", how: "deleted it" },
            { record: "list entry", how: "undid its creation too" },
        ])("drops a $record marked removed once a person restored it and $how", async ({ record, how }) => {
            const ada = character("ada", "Ada", { contextMode: "always" });
            const chat = conversation({ records: { pages: [ada, character("ben", "Ben")] } });
            const target = { kind: "page", pageId: "ben" } as const;
            const writes =
                (text: string | null): Step =>
                (ada) =>
                    written(ada, (changes) => {
                        const kind = text === null ? "delete" : "create";
                        if (record === "list entry") {
                            changeEntry(
                                changes,
                                ada,
                                { target: { slot: "goals", label: "Boat" }, text, kind },
                                byWriter,
                            );
                        } else {
                            const { pages } = chat.state.records;
                            changeRelationship(
                                changes,
                                ada,
                                { target, standing: text, kind },
                                byWriter,
                                pages,
                                new Map(),
                            );
                        }
                    });
            run(chat, [writes("SecretOld")]);
            const { id: created, entryId, relationshipId } = chat.page("ada").history.at(-1)!;
            await chat.send();
            run(chat, [writes(null)]);
            const removed = await chat.send();
            expect(removed.texts.at(-1)).toContain("Removed: [Ada: ");
            expect(removed.sent).toContain("SecretOld");
            // The writer's removal that nobody touched keeps its mark, and the section as sent.
            expectUnchanged(removed, await chat.send());

            run(chat, [
                personReverts,
                (ada) =>
                    how !== "deleted it"
                        ? revertChange(ada, created, byPerson)!.page
                        : applyPageEdit(
                              ada,
                              entryId
                                  ? { kind: "entryDelete", pageId: "ada", entryId }
                                  : { kind: "relationshipDelete", pageId: "ada", relationshipId: relationshipId! },
                              byPerson,
                          )!,
            ]);
            const second = await chat.send();
            expect(second.update.rebuild).toBe("revoked");
            expect(JSON.stringify(second.plan.section)).not.toContain("SecretOld");
            expectUnchanged(second, await chat.send());
        });

        it("drops a hidden relationship the writer deleted since", async () => {
            const chat = conversation({ records: { pages: cast() } });
            await chat.send();
            const ada = chat.page("ada");
            const [ben, ...others] = ada.relationships!;
            const target = { kind: "page", pageId: "ben" } as const;
            const marked = { ...ada, relationships: [{ ...ben, suppressed: true as const }, ...others] };
            chat.setPage(
                written(marked, (changes) =>
                    changeRelationship(
                        changes,
                        marked,
                        { target, standing: null, kind: "delete" },
                        byWriter,
                        chat.state.records.pages,
                        new Map(),
                    ),
                ),
            );
            const second = await chat.send();
            expect(second.update.rebuild).toBe("revoked");
            expect(second.sent).not.toContain("Trusts him");
        });
    });

    describe("of a heading a page repeats", () => {
        const repeated = (heading: string, first: string, second: string, contextMode: MemoryPage["contextMode"]) => {
            const ada = character("ada", "Ada", {
                contextMode,
                sections: [section(heading, first), section(heading, second)],
                history: changedByWriter(heading),
            });
            if (heading === "relationships") delete ada.relationships;
            return conversation({ records: { pages: [ada, character("ben", "Ben"), character("cole", "Cole")] } });
        };
        const hideFirst = (chat: ReturnType<typeof conversation>) => {
            const ada = chat.page("ada");
            chat.setPage({ ...ada, sections: [{ ...ada.sections[0], suppressed: true }, ...ada.sections.slice(1)] });
        };

        it.each([
            { heading: "currentState", first: "SecretOld", second: "Visible", contextMode: "always" as const },
            { heading: "currentState", first: "SecretOld", second: "Visible", contextMode: "auto" as const },
            {
                heading: "relationships",
                first: "Ben: SecretOld",
                second: "Cole: Visible",
                contextMode: "auto" as const,
            },
            { heading: "relationships", first: "Ben: SecretOld", second: "Ben: Visible", contextMode: "auto" as const },
        ])("drops the one section hidden, $second beside it ($heading, $contextMode)", async (stored) => {
            const chat = repeated(stored.heading, stored.first, stored.second, stored.contextMode);
            const first = await chat.send();
            expect(first.sent).toMatch(/SecretOld[^]*Visible/);
            hideFirst(chat);
            const hidden = await chat.send();
            expect(hidden.update.rebuild).toBe("revoked");
            expect(JSON.stringify(hidden.plan.section)).not.toContain("SecretOld");
            expect(hidden.sent).toContain("Visible");
            expectUnchanged(hidden, await chat.send());
        });

        it("drops the one section a person deleted, and patches one the writer dropped or a person reworded", async () => {
            const change = { heading: "currentState", kind: "delete" as const, body: null };
            const dropped = repeated("currentState", "SecretOld", "Visible", "auto");
            const first = await dropped.send();
            dropped.setPage(
                written(dropped.page("ada"), (changes) =>
                    changeSection(changes, dropped.page("ada"), change, byWriter),
                ),
            );
            expect(addedPatch(first, await dropped.send())).toContain("Updated: [Ada: currentState]\nVisible");

            const reworded = repeated("currentState", "SecretOld", "Visible", "auto");
            const before = await reworded.send();
            reworded.setPage(
                applyPageEdit(
                    reworded.page("ada"),
                    { kind: "section", pageId: "ada", heading: "currentState", body: "Now known" },
                    byPerson,
                )!,
            );
            expect(addedPatch(before, await reworded.send())).toContain("[Ada: currentState]\nNow known Visible");

            const deleted = repeated("currentState", "SecretOld", "Visible", "auto");
            await deleted.send();
            deleted.setPage(
                applyPageEdit(
                    deleted.page("ada"),
                    { kind: "sectionDelete", pageId: "ada", heading: "currentState" },
                    byPerson,
                )!,
            );
            const after = await deleted.send();
            expect(after.update.rebuild).toBe("revoked");
            expect(after.sent).not.toContain("SecretOld");
            expect(after.sent).toContain("[Ada: currentState]\nVisible");
        });

        it("drops the one section a person deleted although the writer changed the other since", async () => {
            const chat = repeated("currentState", "SecretOld", "Visible", "auto");
            await chat.send();
            const left = applyPageEdit(
                chat.page("ada"),
                { kind: "sectionDelete", pageId: "ada", heading: "currentState" },
                byPerson,
            )!;
            const change = { heading: "currentState", kind: "change" as const, body: "Now known" };
            chat.setPage(written(left, (changes) => changeSection(changes, left, change, byWriter)));
            const second = await chat.send();
            expect(second.update.rebuild).toBe("revoked");
            expect(second.sent).toContain("[Ada: currentState]\nNow known");
            expect(second.sent).not.toContain("SecretOld");
        });
    });

    it("covers what a holder openly knew before the fact became a secret", async () => {
        const open = { ...secret, visibility: "common" as const };
        const chat = conversation({ records: { pages: cast(), facts: [open], stage: ["ada"] } });
        expect((await chat.send()).sent).toContain('[Ada: knowledge]\nknows: "The gate code is nine"\n');
        chat.state.records.facts = [secret];
        const second = await chat.send();
        expect(second.update.rebuild).toBe("revoked");
        expect(second.sent.match(/The gate code is nine".*/g)).toEqual(['The gate code is nine" (private to Ada)']);
    });

    it("drops the wording of an event taken back once the page has gone back to the older one", async () => {
        const events = [eventOf("e1", turns, "a1"), eventOf("e2", turns, "a2")];
        const before = cast({ relationships: [relationship("ben", "Trusts him", ["e1"])] });
        const chat = conversation({ records: { pages: before, events } });
        await chat.send();
        chat.setPage({ ...before[0], relationships: [relationship("ben", "Suspects him", ["e2"])] });
        const second = await chat.send();
        expect(second.plan.action).toBe("append");

        chat.state.records.events = [events[0], { ...events[1], status: "retracted" }];
        // While the page still says it, the wording stands, as it does on the card.
        expectUnchanged(second, await chat.send());
        chat.setPage(before[0]);
        const rewound = await chat.send();
        expect(rewound.update.rebuild).toBe("revoked");
        expect(rewound.sent).toContain("Ben: Trusts him");
        expect(rewound.sent).not.toContain("Suspects him");
    });
});

describe("a new base", () => {
    it("holds the current selection alone: no earlier wording, and nothing only an earlier search found", async () => {
        const chat = conversation({ records: { pages: cast() } });
        await chat.send();
        chat.setPage({
            ...chat.page("ada"),
            relationships: [
                relationship("ben", "Suspects he sold the key"),
                ...chat.page("ada").relationships!.slice(1),
            ],
        });
        await chat.send();
        chat.state.records.stage = ["ada", "ben"];
        const kept = await chat.send();
        expect(kept.sent).toContain("Trusts him with the archive key");
        expect(kept.sent).toContain("Owes him a favor");

        const compacted = await chat.send({ compact: true });
        expect(compacted.plan).toMatchObject({ action: "rebuild", reason: "compact" });
        expect(compacted.texts).toHaveLength(2);
        expect(compacted.sent).toContain("Ben: Suspects he sold the key");
        expect(compacted.sent).not.toMatch(/Trusts him|Owes him|Cole|Dora|<Update/);
        const labels = compacted.plan.section.base.items.map(({ key }) => key).sort();
        expect(labels).toEqual(compacted.selection.pieces.map(({ item }) => item.key).sort());
    });

    it("leaves a record that settled into the long-term part to that part", async () => {
        const turns = [...OPENING];
        const chat = conversation({
            records: { events: [eventOf("e1", turns, "a1")] },
            turns,
            targets: { flow: 6000 },
            flowEvents: 0,
        });
        const grow = (n: number) => {
            turns.push(
                { id: `u${n}`, role: "user", text: "Onward." },
                { id: `a${n}`, role: "char", text: `Reply ${n}.` },
            );
            chat.state.records.events = [...chat.state.records.events, eventOf(`e${n - 1}`, turns, `a${n - 1}`)];
        };
        const staged: Sent[] = [await chat.send()];
        let turn = 3;
        for (; turn < 40; turn += 1) {
            grow(turn);
            const sent = await chat.send();
            staged.push(sent);
            if (staged.length > 3 && sent.selected.placement?.longTermRebuilt) break;
        }
        const waiting = staged.at(-2)!;
        const settled = staged.at(-1)!;
        expect(waiting.selected.stagedLongTermTags?.length).toBeGreaterThan(0);
        expect(waiting.plan.action).toBe("append");
        expect(settled.update.rebuild).toBe("promoted");
        const stable = `${settled.selected.chats[0].content}`;
        for (const { item } of waiting.selection.pieces) {
            const id = /Title (e\d+):/.exec(item.text)![1];
            expect(stable.includes(`Title ${id}:`)).not.toBe(settled.sent.includes(`Title ${id}:`));
        }
    });

    it("reads a legacy relationships section one target at a time", async () => {
        const legacy = (body: string): MemoryPage => {
            const ada = character("ada", "Ada", { sections: [section("relationships", body)] });
            delete ada.relationships;
            return ada;
        };
        const chat = conversation({
            records: { pages: [legacy("- Ben: Trusts him\n- Cole: Owes him"), ...cast().slice(1)] },
        });
        const first = await chat.send();
        chat.setPage(
            written(chat.page("ada"), (changes) =>
                changeSection(
                    changes,
                    chat.page("ada"),
                    { heading: "relationships", body: "- Ben: Trusts him\n- Dora: Avoids her", kind: "change" },
                    byWriter,
                ),
            ),
        );
        const patch = addedPatch(first, await chat.send());
        expect(patch).toContain("Updated: [Ada: relationship with Dora]\nDora: Avoids her");
        expect(patch).toContain("Removed: [Ada: relationship with Cole]");
        expect(patch).not.toContain("Trusts him");
    });
});

describe("knowledge", () => {
    it("is one item wherever a common fact shows, and drops what a character learned from what they lack", async () => {
        const code = fact("f1", "The gate code is nine", {
            visibility: "secret",
            holders: [{ pageId: "ada", stance: "believes" }],
        });
        const bell = fact("f2", "The bell cracked", { subjectPageId: "dora" });
        const scene = page("scene", { type: "scene", title: "Scene", participants: ["ada", "ben"], sections: [] });
        const chat = conversation({
            records: { pages: [scene, ...cast()], facts: [code, bell], stage: ["ada", "ben"] },
        });
        const first = await chat.send();
        expect(first.sent).toContain('[Scene: fact]\nfact: "The bell cracked"');
        expect(first.sent).toContain('[Ada: knowledge]\nbelieves: "The gate code is nine" (private to Ada)');
        expect(first.sent).toContain('[Ben: unaware]\ndoes not know: "The gate code is nine"');

        // Dora enters: the fact now belongs to her line, and says the same.
        chat.state.records.stage = ["ada", "ben", "dora"];
        const entered = await chat.send();
        expect(entered.texts.at(-1)).not.toContain("bell cracked");

        chat.state.records.facts = [
            {
                ...code,
                holders: [
                    { pageId: "ada", stance: "knows" },
                    { pageId: "ben", stance: "knows" },
                ],
            },
            bell,
        ];
        const patch = addedPatch(entered, await chat.send());
        expect(patch).toContain("Removed: [Ben: unaware]");
        expect(patch).toContain('knows: "The gate code is nine" (private to Ada, also known to Ben)');
        expect(patch).toContain('knows: "The gate code is nine" (private to Ben, also known to Ada)');
    });

    it("takes back that a character lacks a secret once another fact of the same text names them", async () => {
        const code = fact("f1", "The gate code is nine", {
            visibility: "secret",
            holders: [{ pageId: "ada", stance: "knows" }],
        });
        const chat = conversation({ records: { pages: cast(), facts: [code], stage: ["ada", "ben"] } });
        const first = await chat.send();
        expect(first.sent).toContain('[Ben: unaware]\ndoes not know: "The gate code is nine"');
        chat.state.records.facts = [
            code,
            { ...code, id: "f2", holders: [...code.holders, { pageId: "ben", stance: "knows" }] },
        ];
        expect(addedPatch(first, await chat.send())).toContain("Removed: [Ben: unaware]");
    });
});

it("leaves an old section it has sent in place when a later send has no room for it", async () => {
    const ada = character("ada", "Ada", {
        contextMode: "always",
        sections: [section("goals", "- Find the brass key\n".repeat(20)), section("currentState", "Waits on the pier")],
    });
    const mill = page("mill", { type: "location", title: "Mill", contextMode: "always" });
    const chat = conversation({ records: { pages: [ada, mill], stage: [] } });
    const first = await chat.send();
    expect(first.sent).toContain("Find the brass key");
    chat.setPage({ ...mill, sections: [section("currentState", "The wheel turns. ".repeat(80))] });
    const second = await chat.send();
    expect(second.selection.stable).toContain("The wheel turns.");
    expect(second.selected.excluded).toEqual([{ id: "ada", kind: "page", lane: "required", reason: "budget" }]);
    expectUnchanged(first, second);
});

describe("the memory budget", () => {
    const memoryTokens = (sent: Sent) =>
        sent.selection.stable.length +
        (sent.selection.currentPoint?.length ?? 0) +
        sent.texts.reduce((sum, text) => sum + text.length, 0);

    it("starts a new base once the kept items and the patches outgrow it", async () => {
        const chat = conversation({ records: { pages: cast() }, maximum: 1500 });
        let last = await chat.send();
        let rebuilt = 0;
        for (let turn = 0; turn < 12; turn += 1) {
            chat.setPage({
                ...chat.page("ada"),
                relationships: [
                    relationship("ben", `Reconsiders him for the ${turn}th time`),
                    ...chat.page("ada").relationships!.slice(1),
                ],
            });
            last = await chat.send();
            expect(memoryTokens(last)).toBeLessThanOrEqual(1500);
            if (last.update.rebuild === "budget") {
                rebuilt += 1;
                expect(last.sent).not.toContain("<Update");
            }
        }
        expect(rebuilt).toBeGreaterThan(0);
        expect(rebuilt).toBeLessThan(6);
    });

    it("gives up the last admitted optional records when the item names do not fit, and reports what stayed", async () => {
        const places = Array.from({ length: 12 }, (_, index) =>
            page(`p${index}`, {
                title: `Place ${index}`,
                type: "location",
                // Two items on one card line, so the section spends a second name where the card does not.
                sections: [
                    section("overview", `Stone ${index} by the water`, 100 - index),
                    section("currentState", "Wet", 1),
                ],
            }),
        );
        const stage = places.map(({ id }) => id);
        const roomy = await conversation({ records: { pages: places, stage } }).send();
        expect(shownMemoryTags(roomy.plan.section, roomy.selection).size).toBe(12);

        const cardTokens = roomy.selected.volatile!.content.replace(/^\[m:\S+ /gm, "").length;
        const tight = await conversation({ records: { pages: places, stage }, maximum: cardTokens }).send();
        expect(tight.selected.items).toHaveLength(12);
        expect(memoryTokens(tight)).toBeLessThanOrEqual(cardTokens);
        const shown = shownMemoryTags(tight.plan.section, tight.selection);
        expect(shown.size).toBeGreaterThan(0);
        const admitted = [...new Set(tight.selection.pieces.map(({ tag }) => tag))];
        expect([...shown]).toEqual(admitted.slice(0, shown.size));
        expect(tight.sent).not.toContain("Stone 11");
    });

    it("refuses, cutting nothing, when the required items alone do not fit under their names", async () => {
        const pages = cast({ title: "Ada of the northern lighthouse and the old quay", contextMode: "always" });
        const roomy = conversation({ records: { pages }, targets: { pages: 0 } });
        const first = await roomy.send();
        const required = first.selection.pieces;
        expect(new Set(required.map(({ lane, id }) => `${lane} ${id}`))).toEqual(new Set(["required ada"]));
        const needed = memoryTokens(first);

        // One token short of the named items, though the card, naming Ada once, still fits.
        const tight = conversation({ records: { pages }, targets: { pages: 0 }, maximum: needed - 1 });
        const { selected, answer } = await tight.answerSend();
        expect(selected.items).toHaveLength(1);
        expect(answer).toMatchObject({ type: "requiredOverLimit", tokens: needed, limit: needed - 1 });
        expect(answer).toMatchObject({ pages: [{ id: "ada", tokens: expect.any(Number) }] });

        tight.state.maximum = needed;
        const exact = await tight.send();
        expect(memoryTokens(exact)).toBe(needed);
        expect(shownMemoryTags(exact.plan.section, exact.selection)).toEqual(new Set(required.map(({ tag }) => tag)));

        // A committed section meets the same limit when it needs a new base.
        tight.state.maximum = needed - 1;
        tight.setPage({
            ...tight.page("ada"),
            entries: tight.page("ada").entries!.map((stored) => ({ ...stored, text: `${stored.text}.` })),
        });
        expect((await tight.answerSend()).answer).toMatchObject({ type: "requiredOverLimit", limit: needed - 1 });
        tight.state.maximum = needed + 3;
        const rebuilt = await tight.send();
        expect(rebuilt.plan).toMatchObject({ action: "rebuild", reason: "budget" });
        expect(memoryTokens(rebuilt)).toBe(needed + 3);
        expect(rebuilt.plan.section.base.items).toHaveLength(required.length);
    });

    it("counts a record it kept in a richer form as shown, and one it lacks as not", async () => {
        const chat = conversation({ records: { pages: cast() } });
        const first = await chat.send();
        const tags = new Set(first.selection.pieces.map(({ tag }) => tag));
        expect(shownMemoryTags(first.plan.section, first.selection)).toEqual(tags);
        chat.setPage({
            ...chat.page("ada"),
            relationships: [relationship("ben", "Suspects him"), ...chat.page("ada").relationships!.slice(1)],
        });
        const second = await chat.send();
        expect(shownMemoryTags(second.plan.section, second.selection)).toEqual(tags);
        const stale = shownMemoryTags(first.plan.section, second.selection);
        expect([...tags].filter((tag) => !stale.has(tag))).toEqual(["[m:ada#midTerm]"]);
    });
});

describe("a section shared with other text", () => {
    it("leaves the other items alone and renders only its own", async () => {
        const chat = conversation({ records: { pages: cast() } });
        const first = await chat.send();
        const lore = { key: "lore:gate", label: "Gate", text: "The gate is shut", group: "lore" };
        const own = first.plan.section.base.items;
        const shared: DynamicNamedItem[] = [...own, { ...lore, name: "Gate" }];
        expect(renderMemoryDynamicBase(shared, { rule: true })).toEqual(first.plan.section.base.entries);
        expect(shared.filter(isMemoryDynamicItem)).toEqual(own);

        const update = await planMemoryDynamicUpdate({
            committed: {
                ...first.plan.section,
                base: {
                    items: shared,
                    entries: [
                        ...first.plan.section.base.entries,
                        { role: "system", content: dynamicItemBlock({ ...lore, name: "Gate" }) },
                    ],
                },
            },
            selection: first.selection,
            tokenizer: characters,
            maximum: 20_000,
        });
        if (update.type !== "update") throw new Error("The required items do not fit");
        expect(update.rebuild).toBeUndefined();
        expect(update.items.some(({ key }) => key === lore.key)).toBe(false);
        expect(update.items).toHaveLength(own.length);
    });

    it("counts the first-memory patch's RULE_HEADER against the memory maximum after a lore-only base", async () => {
        const chat = conversation({
            records: {
                pages: [],
                threads: [
                    {
                        id: "t1",
                        title: "Investigate warehouse",
                        state: "open",
                        who: [],
                        openedBy: "e1",
                    },
                ],
            },
        });
        const first = await chat.send();
        expect(first.selection.stable).toBe("");
        const loreItem = { key: "lore:a", label: "Lore", text: "Harbor background", group: "lore:stays:r" };
        const loreOnly = commitDynamicSection(
            composeDynamicSection([loreItem], (items) => [
                { role: "system", content: items.map(dynamicItemBlock).join("\n\n") },
            ]),
            1,
        );
        const memItem = first.selection.pieces[0].item;
        const namedMem: DynamicNamedItem = { ...memItem, name: memItem.label };
        const pointTokens = first.selection.currentPoint?.length ?? 0;
        const withoutRule = pointTokens + renderDynamicPatch(1, [namedMem]).content.length;
        const withRule = pointTokens + renderDynamicPatch(1, [namedMem], RULE_HEADER).content.length;
        expect(withRule).toBeGreaterThan(withoutRule);

        // Fitting only without RULE_HEADER triggers a budget rebuild; fitting with RULE_HEADER allows appending.
        const tight = await planMemoryDynamicUpdate({
            committed: loreOnly,
            selection: first.selection,
            tokenizer: characters,
            maximum: withRule - 1,
        });
        expect(tight).toMatchObject({ type: "update", rebuild: "budget" });

        const enough = await planMemoryDynamicUpdate({
            committed: loreOnly,
            selection: first.selection,
            tokenizer: characters,
            maximum: withRule,
        });
        expect(enough).toMatchObject({ type: "update" });
        expect("rebuild" in enough ? enough.rebuild : undefined).toBeUndefined();
        expect(
            memoryDynamicPatchLead({ rule: true })({
                base: loreOnly.base,
                previous: [],
                changes: [namedMem],
            }),
        ).toBe(RULE_HEADER);
    });
});
