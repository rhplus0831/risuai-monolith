// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { MAX_READ_RESPONSE_BYTES } from "../../../../../shared/resources.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import { parseMemoryPackage } from "./importPackage.ts";

vi.mock("../../../../../src/ts/storage/serverAuth", async () => {
    const fixture = "../../../../../src/ts/storage/tests/serverAuthMock.ts";
    return (await import(fixture)).createServerAuthMock();
});

// Literal wire fixture, with substitutions only for the malformed-record cases below.
const pageText =
    '---\nid: "place"\ntype: "location"\ntitle: "Place"\naliases: []\ncontextMode: "auto"\nlinks: []\nsections: [{"heading":"Facts","provenance":[],"sources":[],"locked":false,"updatedAt":1,"bodyLines":1}]\n---\n\n## Facts\n\nAt the harbor\n\n';

it.each(["location", "scene"] as const)("imports a %s page with trashedAt metadata as a live page", (type) => {
    const contextMode = type === "scene" ? "always" : "auto";
    const text = pageText
        .replace('type: "location"', `type: ${JSON.stringify(type)}`)
        .replace('contextMode: "auto"', `contextMode: ${JSON.stringify(contextMode)}\ntrashedAt: 123`);
    const parsed = parseMemoryPackage([{ path: `pages/${type}/place.md`, text }]);
    expect(parsed).toStrictEqual({
        pages: [
            {
                id: "place",
                type,
                title: "Place",
                aliases: [],
                contextMode,
                links: [],
                sections: [
                    {
                        heading: "Facts",
                        body: "At the harbor",
                        provenance: [],
                        sources: [],
                        locked: false,
                        updatedAt: 1,
                    },
                ],
                history: [],
            },
        ],
        events: [],
        facts: [],
        threads: [],
        refusals: [],
    });
    expect(parsed.pages[0]).not.toHaveProperty("trashedAt");
});

it("refuses bad files individually without losing valid pages or polluting prototypes", () => {
    const files = [
        { path: "pages/location/good.md", text: pageText.replace('id: "place"', 'id: "good"') },
        { path: "pages/location/bad.md", text: "broken frontmatter" },
        { path: "pages/location/duplicate.md", text: pageText.replace('id: "place"', 'id: "good"') },
        { path: "pages/location/invalid.md", text: pageText.replace('id: "place"', 'id: "\\u0000"') },
        {
            path: "pages/location/large.md",
            text: pageText.replace("At the harbor", "x".repeat(MAX_READ_RESPONSE_BYTES + 1)),
        },
        {
            path: "pages/scene/first.md",
            text: pageText.replace('id: "place"', 'id: "scene"').replace('type: "location"', 'type: "scene"'),
        },
        {
            path: "pages/scene/second.md",
            text: pageText.replace('id: "place"', 'id: "scene-two"').replace('type: "location"', 'type: "scene"'),
        },
        { path: "timeline.md", text: '---\npackageVersion: 4\nrevision: "r"\n---\n\n' },
        { path: "threads.md", text: '---\npackageVersion: 4\nrevision: "r"\n---\n\n' },
        {
            path: "pages/location/prototype.md",
            text: pageText.replace('id: "place"', 'id: "prototype"\n__proto__: {"pollutedByPackage":true}'),
        },
    ];
    const parsed = parseMemoryPackage(files);
    expect(parsed.pages.map(({ id }) => id)).toEqual(["good", "scene", "prototype"]);
    expect(parsed.refusals.map(({ file, reason }) => ({ file, reason }))).toEqual(
        expect.arrayContaining([
            { file: "pages/location/bad.md", reason: "unreadable" },
            { file: "pages/location/duplicate.md", reason: "duplicateId" },
            { file: "pages/location/invalid.md", reason: "invalidId" },
            { file: "pages/location/large.md", reason: "tooLarge" },
            { file: "pages/scene/second.md", reason: "secondScene" },
            { file: "timeline.md", reason: "newerVersion" },
            { file: "threads.md", reason: "newerVersion" },
        ]),
    );
    expect(parsed.refusals).toHaveLength(7);
    expect(Object.getPrototypeOf(parsed.pages[2])).toBe(Object.prototype);
    expect(Object.hasOwn(Object.prototype, "pollutedByPackage")).toBe(false);
    expect(Object.hasOwn(Array.prototype, "pollutedByPackage")).toBe(false);
    expect(parsed.events).toEqual([]);
    expect(parsed.threads).toEqual([]);
});

// What the tab's renderers write, which the client's test keeps true.
const renderedPackage = new URL("../../../tests/fixtures/memoryPackage.json", import.meta.url);

it("round trips a story date and pending page patches through the Markdown timeline renderer and package import", async () => {
    // A computed path keeps the client module graph out of the server's TypeScript project.
    const clientModule = "../../../../../src/ts/process/structuredMemory.svelte.ts";
    const { renderMemoryTimeline, renderMemoryThreads } = await import(clientModule);
    const event = {
        ...memoryRecords(["dated"]).events[0],
        pendingPatch: { targets: [{ pageId: "harbor", reason: "Arrival" }, { pageId: "scene" }] },
        storyTime: { text: "At dawn", date: { year: 2025, month: 4, day: 3 } },
    };
    const parsed = parseMemoryPackage([
        { path: "timeline.md", text: renderMemoryTimeline([{ ...event, createdRevision: 1 }], "epoch:1:1") },
        { path: "threads.md", text: renderMemoryThreads([], "epoch:1:1") },
    ]);
    expect(parsed).toStrictEqual({ pages: [], events: [event], facts: [], threads: [], refusals: [] });
});

it("round trips thread reminder answers through Markdown package import", async () => {
    const clientModule = "../../../../../src/ts/process/structuredMemory.svelte.ts";
    const { renderMemoryThreads } = await import(clientModule);
    const [muted, rescheduled] = memoryRecords(["muted", "rescheduled"]).threads;
    const threads = [
        { ...muted, reminder: "never" },
        { ...rescheduled, reminder: { from: "turn/문" } },
    ];
    const parsed = parseMemoryPackage([{ path: "threads.md", text: renderMemoryThreads(threads, "epoch:1:1") }]);
    expect(parsed).toStrictEqual({ pages: [], events: [], facts: [], threads, refusals: [] });
});

it("round trips rendered pages, timeline and threads verbatim and drops legacy thread references once", () => {
    const files = JSON.parse(readFileSync(renderedPackage, "utf8")) as { path: string; text: string }[];
    const body = '## x\n---\n```yaml\nid: "not metadata"\n```\n> quote\n';
    const page = {
        id: "place",
        type: "location",
        title: "Place",
        aliases: ["Port"],
        contextMode: "auto",
        links: [],
        reshaped: true,
        history: [],
        sections: [
            { heading: "  Facts\t  and\n details  ", body, provenance: [], sources: [], locked: false, updatedAt: 1 },
        ],
    };
    const event = {
        id: "event",
        title: "Event event",
        summary: body,
        status: "active",
        participants: [],
        storyTime: { text: "Morning" },
        keyLines: [{ speaker: "  Captain\tName ", text: "one\n  two" }],
        stateChanges: [],
        knowledge: [],
        relationshipShifts: [],
        openThreads: {
            add: [{ title: "Return", who: ["place"] }],
            close: ["t"],
            transitions: [{ threadId: "t", to: "done" }],
        },
        sources: [{ messageId: "m0", hash: "hash", index: 0 }],
        writerRun: "run",
    };
    const threads = [
        { id: "t", title: "  Return\t soon  ", state: "done", who: ["place"], openedBy: "event", closedBy: "event" },
    ];
    expect(parseMemoryPackage(files)).toEqual({ pages: [page], events: [event], facts: [], threads, refusals: [] });
    const legacy = parseMemoryPackage(
        files
            .slice(0, 2)
            .map((file) => ({ ...file, text: file.text.replace("packageVersion: 3", "packageVersion: 1") })),
    );
    expect(legacy).toEqual({
        pages: [page],
        events: [{ ...event, openThreads: { add: event.openThreads.add, close: [], transitions: [] } }],
        facts: [],
        threads: [],
        refusals: [{ file: "threads.md", reason: "missingThreads" }],
    });
});

it("round trips structured character relationships through renderMemoryPage and rejects dual-source pages", async () => {
    const clientModule = "../../../../../src/ts/process/structuredMemory.svelte.ts";
    const { renderMemoryPage } = await import(clientModule);
    const charPage = {
        id: "ada",
        type: "character" as const,
        title: "Ada",
        aliases: [],
        contextMode: "auto" as const,
        links: [],
        sections: [{ heading: "identity", body: "Watchman", provenance: [], sources: [], locked: false, updatedAt: 1 }],
        relationships: [
            {
                id: "rel-1",
                target: { kind: "page" as const, pageId: "ben", fallbackName: "Ben" },
                standing: "Trusted partner",
                locked: false,
                updatedAt: 5,
                provenance: [],
                sources: [],
                userCorrected: true as const,
            },
        ],
        history: [],
    };
    const rendered = renderMemoryPage(charPage);
    expect(parseMemoryPackage([{ path: "pages/character/ada.md", text: rendered }])).toStrictEqual({
        pages: [charPage],
        events: [],
        facts: [],
        threads: [],
        refusals: [],
    });

    const dualSource = renderMemoryPage({
        ...charPage,
        sections: [
            ...charPage.sections,
            {
                heading: "relationships",
                body: "- Ben: Duplicate",
                provenance: [],
                sources: [],
                locked: false,
                updatedAt: 2,
            },
        ],
    });
    const refused = parseMemoryPackage([{ path: "pages/character/ada.md", text: dualSource }]);
    expect(refused.pages).toEqual([]);
    expect(refused.refusals).toEqual([expect.objectContaining({ file: "pages/character/ada.md", reason: "shape" })]);
});

it("round trips v3 facts.md through renderMemoryFacts and accepts v2 packages without facts.md", async () => {
    const clientModule = "../../../../../src/ts/process/structuredMemory.svelte.ts";
    const { renderMemoryFacts, renderMemoryTimeline, renderMemoryThreads } = await import(clientModule);
    const fact = {
        id: "fact-1",
        fact: "The lighthouse hides a cellar",
        visibility: "secret" as const,
        subjectPageId: "lighthouse",
        holders: [{ pageId: "ada", stance: "knows" as const, sinceEventId: "e1" }],
        quote: "There is a cellar beneath the beacon.",
        provenance: ["e1"],
        sources: [{ messageId: "m0", hash: "h0", index: 0 }],
        locked: false,
        updatedAt: 7,
    };
    const parsedV3 = parseMemoryPackage([{ path: "facts.md", text: renderMemoryFacts([fact], "epoch:1:1") }]);
    expect(parsedV3).toStrictEqual({ pages: [], events: [], facts: [fact], threads: [], refusals: [] });

    const v2Timeline = renderMemoryTimeline([], "r").replace("packageVersion: 3", "packageVersion: 2");
    const v2Threads = renderMemoryThreads([], "r").replace("packageVersion: 3", "packageVersion: 2");
    expect(
        parseMemoryPackage([
            { path: "timeline.md", text: v2Timeline },
            { path: "threads.md", text: v2Threads },
        ]),
    ).toStrictEqual({ pages: [], events: [], facts: [], threads: [], refusals: [] });
});
