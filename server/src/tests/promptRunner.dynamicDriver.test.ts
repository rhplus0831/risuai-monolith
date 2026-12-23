// @vitest-environment node
import { expect, it } from "vitest";
import { DeviceError, runSequence } from "./dynamicDevice/driver.ts";
import { sequenceOf } from "./dynamicDevice/generator.ts";
import { providerState } from "./promptRunnerHarness.ts";
import type { Action, LoreSeed, PageSeed, RequestRecord, Sequence, Trace, World } from "./dynamicDevice/types.ts";

// The device's driver on fixed sequences, without its reference model: each kind of action shows in the next
// request, and sequences of one file do not reach each other.

const lore = (slot: `L${number}`, marker: string, keyword?: string): LoreSeed => ({
    slot,
    id: `lore-${slot}`,
    comment: `Entry ${slot}`,
    home: "character",
    activation: keyword ? { keyword } : "always",
    text: `${marker} text`,
    marker,
});
const LORE = [lore("L1", "Mk0001x"), lore("L2", "Mk0002x", "rain"), lore("L3", "Mk0003x", "hail")];
const READS_MOOD: LoreSeed = { ...LORE[1], text: `${LORE[1].text} {{getvar::mood}}`, reads: "mood" };
const PAGES: PageSeed[] = [
    {
        slot: "P1",
        title: "Ada",
        kind: "character",
        mode: "always",
        records: [
            { item: "P1.state", part: "currentState", text: "Mk1001x state", marker: "Mk1001x" },
            { item: "P1.goal.1", part: "goal", label: "Pier", text: "Mk1002x goal", marker: "Mk1002x" },
            { item: "P1.fact.1", part: "fact", text: "Mk1003x fact", marker: "Mk1003x" },
            { item: "P1.rel.P2", part: "relationship", to: "P2", text: "Mk1004x bond", marker: "Mk1004x" },
        ],
    },
    {
        slot: "P2",
        title: "Cole",
        kind: "character",
        mode: "always",
        records: [{ item: "P2.state", part: "currentState", text: "Mk2001x state", marker: "Mk2001x" }],
    },
];
const NOTE: PageSeed = {
    slot: "P3",
    title: "Almanac",
    kind: "note",
    mode: "always",
    records: [{ item: "P3.note", part: "note", text: "Mk3001x tides", marker: "Mk3001x" }],
};
const world = (fields: Partial<World> = {}): World => ({
    format: "openai",
    warming: false,
    policy: { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null, onCacheExpiry: false },
    assumedCacheMinutes: 5,
    lore: LORE,
    pages: [],
    vars: {},
    credential: "Mk8000x",
    ...fields,
});
const send = (...keywords: `L${number}`[]): Action => ({ type: "send", keywords, reply: "ok" });

const sectionText = ({ entries, section }: RequestRecord) =>
    section
        ? entries
              .slice(section.from, section.to)
              .map(({ text }) => text)
              .join("\n---\n")
        : "";
const allApplied = ({ outcomes }: Trace) => expect(outcomes.filter(({ result }) => result !== "applied")).toEqual([]);

/** Runs a list that must apply whole, and returns its trace. */
async function play(actions: Action[], fields: Partial<World> = {}) {
    const trace = await runSequence({ world: world(fields), actions });
    allApplied(trace);
    return trace;
}
const MEMORY = { pages: PAGES };
const CLAUDE = { format: "claude", warming: true } as const;
const WAIT: Action = { type: "advance", ms: 320_000 };

// One row: the actions between two sends, the second send, and what its section holds, lacks and reports.
type Row = {
    name: string;
    fields?: Partial<World>;
    first?: Action;
    actions: Action[];
    next?: Action;
    has?: string[];
    lacks?: string[];
    report: Record<string, unknown>;
};
const rows: Row[] = [
    { name: "nothing", actions: [], has: ["Mk0002x"], report: { action: "reuse" } },
    {
        name: "loreEdit",
        actions: [{ type: "loreEdit", slot: "L2", text: "Mk0102x new", marker: "Mk0102x" }],
        has: ["Mk0002x", "Updated: [Lore]\nMk0102x new"],
        report: { action: "append", patches: 1 },
    },
    {
        name: "loreRename",
        actions: [{ type: "loreRename", slot: "L2", comment: "Another name" }],
        has: ["Mk0002x"],
        lacks: ["Another name"],
        report: { action: "reuse" },
    },
    {
        name: "loreDelete",
        first: send("L2", "L3"),
        actions: [{ type: "loreDelete", slot: "L2" }],
        next: send("L2", "L3"),
        has: ["Mk0003x"],
        lacks: ["Mk0002x"],
        report: { action: "rebuild", reason: "revoked" },
    },
    {
        name: "loreOff",
        first: send("L2", "L3"),
        actions: [{ type: "loreOff", slot: "L2" }],
        next: send("L2", "L3"),
        has: ["Mk0003x"],
        lacks: ["Mk0002x"],
        report: { action: "rebuild", reason: "revoked" },
    },
    {
        name: "loreOff, loreOn",
        actions: [{ type: "loreOff", slot: "L2" }, send("L2"), { type: "loreOn", slot: "L2" }],
        has: ["Mk0002x"],
        report: { action: "compose", reason: "initial" },
    },
    {
        name: "recordAdd of a goal",
        fields: MEMORY,
        actions: [
            {
                type: "recordAdd",
                page: "P1",
                record: { item: "P1.goal.2", part: "goal", label: "Boat", text: "Mk1102x", marker: "Mk1102x" },
            },
        ],
        has: ["Updated: [Ada: goals: Boat]\nBoat: Mk1102x"],
        report: { action: "append" },
    },
    ...(
        [
            ["P1.state", "Mk1001x", "[Ada: currentState]\nMk1109x"],
            ["P1.goal.1", "Mk1002x", "[Ada: goals: Pier]\nPier: Mk1109x"],
            ["P1.fact.1", "Mk1003x", '[Ada: fact]\nfact: "Mk1109x'],
            ["P1.rel.P2", "Mk1004x", "[Ada: relationship with Cole]\nCole: Mk1109x"],
        ] as const
    ).flatMap(([item, old, shown]): Row[] => [
        {
            name: `recordEdit of ${item}`,
            fields: MEMORY,
            actions: [{ type: "recordEdit", item, text: "Mk1109x", marker: "Mk1109x" }],
            has: [old, `Updated: ${shown}`],
            report: { action: "append", patches: 1 },
        },
        {
            name: `recordDelete of ${item}`,
            fields: MEMORY,
            actions: [{ type: "recordDelete", item }],
            has: ["Mk2001x"],
            lacks: [old],
            report: { action: "rebuild", reason: "revoked" },
        },
    ]),
    {
        name: "factHide",
        fields: MEMORY,
        actions: [{ type: "factHide", item: "P1.fact.1" }],
        lacks: ["Mk1003x"],
        report: { action: "rebuild", reason: "revoked" },
    },
    {
        name: "factHide, factShow",
        fields: MEMORY,
        actions: [{ type: "factHide", item: "P1.fact.1" }, send("L2"), { type: "factShow", item: "P1.fact.1" }],
        has: ["Updated: [Ada: fact]"],
        report: { action: "append" },
    },
    {
        name: "pageMode never",
        fields: MEMORY,
        actions: [{ type: "pageMode", page: "P1", mode: "never" }],
        has: ["Mk2001x"],
        lacks: ["Mk100"],
        report: { action: "rebuild", reason: "revoked" },
    },
    {
        name: "pageMode never, always",
        fields: MEMORY,
        actions: [
            { type: "pageMode", page: "P1", mode: "never" },
            send("L2"),
            { type: "pageMode", page: "P1", mode: "always" },
        ],
        has: ["Updated: [Ada: currentState]\nMk1001x", "Mk1002x", "Mk1003x", "Mk1004x"],
        report: { action: "append" },
    },
    {
        name: "pageRename",
        fields: MEMORY,
        actions: [{ type: "pageRename", page: "P2", title: "Colin" }],
        has: ["Colin: Mk1004x"],
        report: { action: "append" },
    },
    {
        name: "pageTrash",
        fields: MEMORY,
        actions: [{ type: "pageTrash", page: "P1" }],
        lacks: ["Mk100"],
        report: { action: "rebuild", reason: "revoked" },
    },
    {
        name: "pageTrash, pageRestore",
        fields: MEMORY,
        actions: [{ type: "pageTrash", page: "P1" }, send("L2"), { type: "pageRestore", page: "P1" }],
        has: ["Updated: [Ada: currentState]\nMk1001x"],
        report: { action: "append" },
    },
    {
        name: "setVar",
        fields: { lore: [LORE[0], READS_MOOD], vars: { mood: "Mk5001x" } },
        actions: [{ type: "setVar", name: "mood", value: "Mk5002x" }],
        has: ["Mk0002x text Mk5001x", "Updated: [Lore]\nMk0002x text Mk5002x"],
        report: { action: "append" },
    },
    {
        name: "connection",
        actions: [{ type: "connection", to: "B" }],
        has: ["Mk0002x"],
        report: { action: "compose", reason: "initial" },
    },
    {
        name: "compact now",
        actions: [
            { type: "loreEdit", slot: "L2", text: "Mk0102x new", marker: "Mk0102x" },
            send("L2"),
            { type: "compact", when: "now" },
        ],
        has: ["Mk0102x"],
        lacks: ["Mk0002x", "<Update"],
        report: { action: "rebuild", reason: "compact", requested: "now" },
    },
    {
        name: "compact at expiry",
        actions: [
            { type: "loreEdit", slot: "L2", text: "Mk0102x new", marker: "Mk0102x" },
            send("L2"),
            { type: "compact", when: "expiry" },
            { type: "advance", ms: 300_000 },
        ],
        has: ["Mk0102x"],
        lacks: ["Mk0002x"],
        report: { action: "rebuild", reason: "compact", requested: "expiry" },
    },
];
it.each(rows)(
    "shows in the next request: $name",
    async ({ name, fields, first, actions, next, has, lacks, report }) => {
        const trace = await play([first ?? send("L2"), ...actions, next ?? send("L2")], fields);
        const last = trace.requests.findLast(({ fresh }) => !fresh)!;
        for (const text of has ?? []) expect(sectionText(last)).toContain(text);
        for (const text of lacks ?? []) expect(JSON.stringify(last.body)).not.toContain(text);
        expect(last.report).toMatchObject(report);
        // The pair: the same prompt outside the section, and inside it a plain base.
        const [a, f] = [trace.freshPair!.accumulated, trace.freshPair!.fresh].map((seq) => trace.requests[seq]);
        expect(a).toBe(last);
        expect(f).toMatchObject({
            fresh: true,
            at: a.at,
            report: { action: "compose", reason: "initial", patches: 0 },
        });
        const outside = ({ entries, section }: RequestRecord) =>
            entries.filter((_, i) => i < section!.from || i >= section!.to);
        expect(outside(f)).toEqual(outside(a));
        if (name === "connection") expect(last).toMatchObject({ connection: "B", body: { model: "m-b" } });
        if (name.startsWith("compact")) {
            const described = trace.requests[1];
            expect(described.preview).toMatchObject({ held: true, estimate: { sent: { patches: 1 } } });
        }
    },
);

it("sends lore and memory of the front outside the section", async () => {
    const identity = { item: "P2.id", part: "identity", text: "Mk2101x", marker: "Mk2101x" } as const;
    const trace = await play(
        [
            send("L2"),
            { type: "loreEdit", slot: "L1", text: "Mk0101x", marker: "Mk0101x" },
            { type: "recordEdit", item: "P3.note", text: "Mk3101x", marker: "Mk3101x" },
            { type: "recordAdd", page: "P2", record: identity },
            send("L2"),
        ],
        { pages: [...PAGES, NOTE] },
    );
    for (const request of trace.requests) {
        expect(sectionText(request)).not.toMatch(/Mk0[01]01x|Mk3[01]01x|Mk2101x/);
        expect(request.section!.from).toBe(2);
    }
    expect(JSON.stringify(trace.requests[1].entries.slice(0, 2))).toMatch(/Mk3101x.*Mk2101x|Mk2101x.*Mk3101x/);
});

it("records previews and OOC previews as assembled, not sent", async () => {
    const trace = await play([
        send("L2"),
        send(),
        { type: "preview" },
        { type: "ooc", anchor: 0, via: "preview" },
        { type: "reroll" },
        { type: "ooc", anchor: 1, via: "preview" },
    ]);
    expect(trace.requests.map(({ kind, sent, anchor }) => [kind, sent, anchor])).toEqual([
        ["send", true, undefined],
        ["send", true, undefined],
        ["preview", false, undefined],
        ["oocPreview", false, 0],
        ["reroll", true, undefined],
        ["oocPreview", false, 1],
        ["reroll", true, undefined],
    ]);
    const chat = trace.requests[3].entries.map(({ text }) => text);
    expect(chat).toContain("rain (step 1)");
    expect(chat.join()).not.toContain("quiet");
    expect(chat.join()).toContain("Where are we now?");
});

const warm = (trace: Trace) => trace.requests.filter(({ kind }) => kind === "warm");
it("warms a Claude sequence, and the next one too, each with its own request", async () => {
    for (const marker of ["Mk7001x", "Mk7002x"]) {
        const trace = await play([send("L2"), WAIT], {
            ...CLAUDE,
            lore: [LORE[0], lore("L2", marker, "rain")],
        });
        expect(warm(trace)).toHaveLength(1);
        const [sent, again] = trace.requests;
        expect(again.at - sent.at).toBe(280_000);
        expect(again).toMatchObject({ action: 1, connection: "A", body: { max_tokens: 10 } });
        expect(sectionText(again)).toBe(sectionText(sent));
        expect(sectionText(again)).toContain(marker);
    }
});
it("warms nothing with automatic refresh off from the start, and refuses a send without a credential", async () => {
    expect(warm(await play([send("L2"), WAIT], { ...CLAUDE, warming: false }))).toEqual([]);
    const trace = await runSequence({
        world: world(CLAUDE),
        actions: [
            send("L2"),
            { type: "credential", op: "replace", value: "Mk8001x" },
            send("L2"),
            { type: "connection", to: "B" },
            send("L2"),
            { type: "warming", on: false },
            send("L2"),
            WAIT,
            { type: "credential", op: "delete" },
            send("L2"),
        ],
    });
    expect(trace.outcomes.map(({ result }) => result)).toEqual([...Array(9).fill("applied"), "refused"]);
    const ordinary = trace.requests.filter(({ kind }) => kind !== "warm");
    expect(ordinary.map(({ headers, connection }) => [headers["x-api-key"], connection])).toEqual([
        ["Mk8000x", "A"],
        ["Mk8001x", "A"],
        ["Mk8001x", "B"],
        ["Mk8001x", "B"],
    ]);
    expect(trace.freshPair).toBeUndefined();
});
it("makes the fresh pair in Claude format", async () => {
    const trace = await play(
        [send("L2"), { type: "recordEdit", item: "P1.goal.1", text: "Mk1102x", marker: "Mk1102x" }, send("L3")],
        { ...CLAUDE, pages: [...PAGES, NOTE] },
    );
    const [a, f] = trace.requests.slice(-2);
    const outside = ({ entries, section }: RequestRecord) => [
        entries.slice(0, section!.from),
        entries.slice(section!.to),
    ];
    expect(outside(f)).toEqual(outside(a));
    expect(sectionText(a)).toContain("<Update 1>");
    expect(sectionText(f)).not.toContain("<Update");
});

it("gives a sequence the same requests alone and after others", async () => {
    const sequence: Sequence = {
        world: world({ ...CLAUDE, pages: [...PAGES, NOTE] }),
        actions: [
            send("L2"),
            WAIT,
            { type: "loreEdit", slot: "L2", text: "Mk0102x", marker: "Mk0102x" },
            { type: "pageMode", page: "P1", mode: "never" },
            send("L2", "L3"),
            { type: "advance", ms: 30_000 },
            { type: "preview" },
            send(),
        ],
    };
    const view = ({ requests }: Trace) =>
        requests.map(({ at, report, laterReport: _again, ...request }) => {
            const { sentAt, ...figures } = report ?? {};
            return { ...request, at: at - requests[0].at, report: figures };
        });
    const alone = view(await runSequence(sequence));
    const module = { ...lore("L4", "Mk0004x", "rain"), home: "module" as const };
    for (let n = 0; n < 20; n++) {
        const dirty: Action[] = [
            send("L2"),
            { type: "credential", op: "replace", value: "Mk8001x" },
            { type: "connection", to: "B" },
            { type: "advance", ms: 50_000 + n * 1000 },
            send("L3"),
            { type: "warming", on: false },
            { type: "credential", op: "delete" },
        ];
        const fields = n % 2 ? { ...CLAUDE, lore: [...LORE, module] } : { ...MEMORY, assumedCacheMinutes: 1 };
        await runSequence({ world: world(fields), actions: dirty });
    }
    expect(view(await runSequence(sequence))).toEqual(alone);
});

const comparable = ({ requests }: Trace) =>
    requests.map(({ at, report, laterReport: _again, ...request }) => {
        const { sentAt: _start, ...figures } = report ?? {};
        return { ...request, at: at - requests[0].at, report: figures };
    });

it("leaves nothing of a sequence behind that ended with a job that never did", async () => {
    const next: Sequence = {
        world: world({ ...CLAUDE, lore: [LORE[0], { ...LORE[1], text: "Mk0202x other", marker: "Mk0202x" }] }),
        actions: [send("L2"), WAIT, send("L2")],
    };
    const alone = comparable(await runSequence(next));
    let release = () => {};
    const hung = new Promise<void>((resolve) => (release = resolve));
    providerState.onRequest = () => hung;
    try {
        const stuck = runSequence({ world: world(MEMORY), actions: [send("L2"), send("L3")] }, { jobLimitMs: 300 });
        await expect(stuck).rejects.toThrow(DeviceError);
    } finally {
        providerState.onRequest = null;
        // The provider answers the abandoned request while the next sequence runs.
        setImmediate(() => release());
    }
    expect(comparable(await runSequence(next))).toEqual(alone);
});

it("ends a sequence that is still running when another one starts", async () => {
    const next: Sequence = { world: world(), actions: [send("L2"), send("L3")] };
    const alone = comparable(await runSequence(next));
    const first = runSequence({ world: world(MEMORY), actions: [send("L2"), send("L3"), send("L2")] });
    const outcome = first.then(
        () => "ended",
        (error) => (error as Error).name,
    );
    expect(comparable(await runSequence(next))).toEqual(alone);
    expect(await outcome).toBe("SupersededError");
});

it("takes a text of another sequence for its own error, not for a product's", async () => {
    // The variable completes a marker that the sequence itself does not hold, as a leftover of another one would.
    const foreign = { ...LORE[1], text: "Mk0002x Mk0{{getvar::mood}}x", reads: "mood" };
    const start = world({ lore: [foreign], vars: { mood: "777" } });
    await expect(runSequence({ world: start, actions: [send("L2")] })).rejects.toThrow(DeviceError);
});

it("gives the sequences of one run markers of their own", () => {
    const seen = new Map<string, number>();
    for (let seed = 0; seed < 400; seed++) {
        for (const marker of new Set(JSON.stringify(sequenceOf(seed)).match(/Mk[0-9a-z]{4}x/g))) {
            expect(seen.get(marker), `${marker} of seed ${seed}`).toBeUndefined();
            seen.set(marker, seed);
        }
    }
});

it("cuts the section at the start of a prompt with nothing in front", async () => {
    const trace = await play([send("L2"), { type: "loreDelete", slot: "L1" }, send("L2")]);
    expect(trace.requests.map(({ section }) => section)).toEqual([
        { from: 1, to: 2 },
        { from: 0, to: 1 },
        { from: 0, to: 1 },
    ]);
});

it("leaves out the fresh pair when asked, and when something followed the last send", async () => {
    const actions = [send("L2")];
    expect((await runSequence({ world: world(), actions }, { freshPair: false })).requests).toHaveLength(1);
    const edit: Action = { type: "loreEdit", slot: "L2", text: "Mk0102x", marker: "Mk0102x" };
    const trace = await play([...actions, edit]);
    expect(trace.freshPair).toBeUndefined();
    expect(trace.requests).toHaveLength(1);
});

it("skips an action whose precondition does not hold and says what the product refused", async () => {
    const { outcomes, requests } = await runSequence({
        world: world(),
        actions: [
            { type: "reroll" },
            { type: "compact", when: "now" },
            { type: "ooc", anchor: 0, via: "preview" },
            { type: "recordDelete", item: "P1.goal.1" },
            { type: "loreOff", slot: "L2" },
            { type: "loreDelete", slot: "L2" },
            { type: "loreEdit", slot: "L2", text: "Mk0102x", marker: "Mk0102x" },
            send("L2"),
        ],
    });
    expect(outcomes.map(({ result }) => result)).toEqual([
        "skipped",
        "refused",
        "skipped",
        "skipped",
        "applied",
        "applied",
        "skipped",
        "refused",
    ]);
    expect(outcomes[1].detail).toBe("none");
    expect(outcomes[7].detail).toContain("chatLoreOverrideOrphaned");
    expect(requests).toEqual([]);
});

const scripts = ["unpunctuated", "rejected", "http500", "toolCall"] as const;
it.each(["openai", "claude"] as const)("names every request of a scripted reply in %s format", async (format) => {
    const kinds = ["autoContinue", "retry", "retry", "toolFollowUp"];
    const trace = await play(
        scripts.map((reply): Action => ({ type: "send", keywords: ["L2"], reply })),
        { format },
    );
    expect(trace.requests.map(({ action, kind }) => [action, kind])).toEqual(
        kinds.flatMap((kind, action) => [
            [action, "send"],
            [action, kind],
        ]),
    );
    // The stored report belongs to the request whose reply was stored.
    expect(trace.requests.map(({ report }) => !!report)).toEqual(scripts.flatMap(() => [false, true]));
});
it.each(["openai", "claude"] as const)("records a Continue and an OOC answer in %s format", async (format) => {
    const trace = await play(
        [send("L2"), { type: "continue" }, send("L3"), { type: "ooc", anchor: 0, via: "answer" }],
        { format },
    );
    expect(trace.requests.map(({ kind, anchor, sent, fresh }) => [kind, anchor, sent, !!fresh])).toEqual([
        ["send", undefined, true, false],
        ["continue", undefined, true, false],
        ["send", undefined, true, false],
        ["ooc", 0, true, false],
        ["reroll", undefined, true, true],
    ]);
    expect(trace.requests[3].entries.map(({ text }) => text).join()).not.toContain("hail");
});

// The other changes a list can hold: what each send's section holds (true) or lacks (false) of the named markers.
type Changes = { name: string; actions: Action[]; fields?: Partial<World>; markers: string[]; sends: boolean[][] };
const changes: Changes[] = [
    {
        name: "loreTwin and loreRecreate",
        actions: [
            { type: "loreTwin", slot: "L5", like: "L2", sameId: true, text: "Mk0005x", marker: "Mk0005x" },
            send("L2"),
            { type: "loreDelete", slot: "L2" },
            send("L2"),
            { type: "loreRecreate", slot: "L6", like: "L2", id: "lore-6", text: "Mk0006x", marker: "Mk0006x" },
            { type: "loreTwin", slot: "L7", like: "L6", sameId: false, text: "Mk0007x", marker: "Mk0007x" },
            send("L2"),
        ],
        markers: ["Mk0002x", "Mk0005x", "Mk0006x", "Mk0007x"],
        sends: [
            [true, true, false, false],
            [false, true, false, false],
            [false, true, true, true],
        ],
    },
    {
        name: "moduleOff, moduleOn, loreEdit and moduleRemove",
        fields: { lore: [...LORE, { ...lore("L4", "Mk0004x", "rain"), home: "module" }] },
        actions: [
            send("L2"),
            { type: "moduleOff" },
            send("L2"),
            { type: "moduleOn" },
            { type: "loreEdit", slot: "L4", text: "Mk0104x", marker: "Mk0104x" },
            send("L2"),
            { type: "moduleRemove" },
            send("L2"),
        ],
        markers: ["Mk0002x", "Mk0004x", "Mk0104x"],
        sends: [
            [true, true, false],
            [true, false, false],
            [true, false, true],
            [true, false, false],
        ],
    },
    {
        name: "versionSwitch",
        fields: { versionB: { L2: { text: "Mk0202x", marker: "Mk0202x" }, L3: null } },
        actions: [
            send("L2", "L3"),
            { type: "versionSwitch", to: "B" },
            send("L2", "L3"),
            { type: "versionSwitch", to: "A" },
            { type: "compact", when: "expiry" },
            { type: "advance", ms: 300_000 },
            send("L2", "L3"),
        ],
        markers: ["Mk0002x", "Mk0202x", "Mk0003x"],
        sends: [
            [true, false, true],
            [false, true, false],
            [true, false, true],
        ],
    },
    {
        name: "injected lore",
        fields: { lore: [LORE[0], LORE[1], { ...LORE[2], injectInto: "L2" }] },
        actions: [send("L2", "L3"), { type: "loreDelete", slot: "L3" }, send("L2")],
        markers: ["Mk0002x text Mk0003x", "Mk0002x"],
        sends: [
            [true, true],
            [false, true],
        ],
    },
    {
        name: "restart",
        actions: [
            send("L2"),
            { type: "loreEdit", slot: "L2", text: "Mk0102x", marker: "Mk0102x" },
            send("L2"),
            { type: "restart" },
            send("L2"),
        ],
        markers: ["Mk0002x", "Mk0102x"],
        sends: [
            [true, false],
            [true, true],
            [false, true],
        ],
    },
    {
        name: "seedEvent",
        fields: MEMORY,
        actions: [
            send("L2"),
            { type: "seedEvent", item: "E1", sourceAction: 0, text: "Mk9001x", marker: "Mk9001x" },
            send("L2"),
        ],
        markers: ["Mk9001x"],
        sends: [[false], [true]],
    },
];
it.each(changes)("drives $name", async ({ actions, fields, markers, sends }) => {
    const trace = await play(actions, fields);
    const made = trace.requests.filter(({ kind }) => kind === "send").map(sectionText);
    expect(made.map((text) => markers.map((marker) => text.includes(marker)))).toEqual(sends);
});
it("warms again on the server a restart made", async () => {
    const trace = await play([send("L2"), { type: "restart" }, WAIT, send("L2"), WAIT], CLAUDE);
    expect(trace.requests.map(({ kind, action }) => [kind, action])).toEqual([
        ["send", 0],
        ["send", 3],
        ["warm", 4],
    ]);
});
it("puts the chat and the character in the trash and back", async () => {
    const trace = await runSequence({
        world: world(),
        actions: [
            send("L2"),
            { type: "chatTrash" },
            send("L2"),
            { type: "chatRestore" },
            send("L2"),
            { type: "characterTrash" },
            { type: "characterRestore" },
            send("L2"),
        ],
    });
    const others = trace.outcomes.filter(({ index }) => index !== 2);
    expect(others.every(({ result }) => result === "applied")).toBe(true);
    expect(trace.outcomes[2]).toMatchObject({ result: "refused", detail: "HTTP 409 chatTrashed" });
    expect(trace.requests.filter(({ fresh }) => !fresh).map(({ action }) => action)).toEqual([0, 4, 7]);
});
it("makes no pair from a reroll after a variable changed", async () => {
    const trace = await play([send("L2"), { type: "setVar", name: "mood", value: "Mk5002x" }, { type: "reroll" }], {
        lore: [LORE[0], READS_MOOD],
        vars: { mood: "Mk5001x" },
    });
    expect(sectionText(trace.requests[1])).toContain("Mk5002x");
    expect(trace.freshPair).toBeUndefined();
});
