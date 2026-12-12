// @vitest-environment node
import { expect, it } from "vitest";
import { createHypaV3Preset } from "../../../../../shared/hypaV3Presets.ts";
import type { Database, Message } from "../../../../../shared/database.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import { showTargets, type PatchRow } from "./patches.ts";
import { createNodeCbsEvaluator } from "../../../tests/cbsHost.ts";
import { parseChatML } from "../../triggers.ts";
import type { CompactionTarget } from "./compact.ts";
import {
    MEMORY_SECTION_BUDGETS,
    type MemoryThread,
    type MemoryThreadState,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
} from "../../../../../shared/structuredMemory.ts";
import {
    parseCustomFrame,
    fillSlots,
    NONE,
    defaultPrompts,
    analysisSlots,
    patchSlots,
    promptThreads,
    assembleAnalysisPrompt,
    assemblePatchPrompt,
    assembleCompactPrompt,
    assembleBatchCompactPrompt,
    assembleChapterPrompt,
    assembleThreadReviewPrompt,
    threadReviewSlots,
    chapterSlots,
    compactSlots,
    batchCompactSlots,
    type AnalysisInput,
    type AnalysisSlots,
} from "./prompts.ts";

const analysisInput: AnalysisInput = {
    language: "English",
    cast: [],
    scene: null,
    threads: [],
    previousTitle: undefined,
    messages: [],
    window: { messages: [], sources: [] },
    speaker: () => "Cara",
};

it("splits default writer system text at the stable boundaries without changing the joined prompt", () => {
    const host = { parseChatML: (text: string) => parseChatML(text, (text) => text) };
    const instructions = "Keep the preset's names.";
    const analysis = analysisSlots({ ...analysisInput, ownerInstructions: "Owner analysis instructions." });
    const patch = patchSlots({
        language: "Korean",
        ownerInstructions: "Owner patch instructions.",
        event: memoryRecords(["event"]).events[0],
        rows: [
            { ...locationPatchRow, sections: [{ heading: "Gate", body: "Open\n[disputed] Closed", disputed: true }] },
        ],
    });
    const lastStableRule = `- A "(was: ...)" line is code's record of the value a change replaced: never write one into a body, which holds only what is true now.`;
    const patchBoundary = patch.rules.indexOf(lastStableRule) + lastStableRule.length;
    expect(patch.rules).toContain(lastStableRule);

    for (const [stage, slots, built, suffix] of [
        ["analysis", analysis, assembleAnalysisPrompt(host, instructions, analysis), `\n\n${instructions}`],
        [
            "patch",
            patch,
            assemblePatchPrompt(host, instructions, patch),
            `${patch.rules.slice(patchBoundary)}\n\nWrite all text but ids in this language: Korean\n\n${instructions}`,
        ],
    ] as const) {
        // The published single-system frame is also a valid custom frame and preserves the former text.
        const frame = parseCustomFrame(host, defaultPrompts()[stage].frame, stage);
        if (!frame.ok) throw new Error(frame.error);
        const former = fillSlots(frame.messages, slots).formated;
        const messages = built.formated;
        expect(messages.map(({ role }) => role)).toEqual(["system", "system", "user"]);
        expect(messages[1].content).toBe(suffix);
        expect(messages[0].content + messages[1].content).toBe(`${former[0].content}\n\n${instructions}`);
        expect(messages.slice(2)).toEqual(former.slice(1));
        expect(messages[0].content.endsWith(stage === "analysis" ? "language: English" : lastStableRule)).toBe(true);
    }
});

it("reports each populated slot in the default analysis frame", () => {
    const host = { parseChatML: (text: string) => parseChatML(text, (text) => text) };
    const slots = {
        ...analysisSlots(analysisInput),
        cast: "Ada",
        threads: "Find the letter",
        facts: "The key is hidden.",
        previous: "Ada left yesterday.",
        messages: "Ada returned.",
    };
    expect(assembleAnalysisPrompt(host, "", slots).slotOccurrences).toEqual(
        Object.entries(slots).map(([name, text]) => ({ name, text })),
    );
});

it("reports repeated custom-frame insertions and skips omitted slots and empty values", () => {
    const host = { parseChatML: (text: string) => parseChatML(text, (text) => text) };
    const frame = parseCustomFrame(
        host,
        "<|im_start|>system<|im_sep|>{{slot::messages}}<|im_end|>\n" +
            "<|im_start|>user<|im_sep|>{{slot::scene}}\n{{slot::threads}}\n{{slot::messages}}<|im_end|>",
        "analysis",
    );
    if (!frame.ok) throw new Error(frame.error);
    const text = "Ada returned with {{slot::cast}}.";
    const { formated, slotOccurrences } = fillSlots(frame.messages, {
        cast: "Ada",
        scene: NONE,
        threads: "",
        messages: text,
    });
    expect(formated.map(({ content }) => content)).toEqual([text, `${NONE}\n\n${text}`]);
    expect(slotOccurrences).toEqual([
        { name: "messages", text },
        { name: "messages", text },
    ]);
});

it("gives custom analysis frames tagged evidence, untagged context and reference instructions", () => {
    const messages: Message[] = [
        { chatId: "old0", role: "char", data: "Older than the context." },
        { chatId: "old1", role: "char", data: '"Prior speech."' },
        { chatId: "old2", role: "user", data: "Prior question?" },
        { chatId: "old3", role: "char", data: "Prior answer." },
        { chatId: "u", role: "user", data: '"Open the gate."' },
        { chatId: "a", role: "char", data: "Gate is open.\nHP: 10/20" },
    ];
    const slots = analysisSlots({
        ...analysisInput,
        messages,
        speaker: ({ role }) => (role === "user" ? "Uma" : "Cara"),
        greetingSpeaker: "Cara",
        window: {
            messages: messages.slice(4),
            sources: messages
                .slice(4)
                .map((message, index) => ({ messageId: message.chatId!, index: index + 4, hash: "source" })),
            greeting: { source: { fmIndex: -1, hash: "greeting" }, text: '"Welcome home."' },
        },
    });
    const expectedMessages =
        '[greeting] Cara:\n[q1] "Welcome home."\n\n[m:u] Uma:\n[q2] "Open the gate."\n\n[m:a] Cara:\n[s1] Gate is open.\n[s2] HP: 10/20';
    const expectedContext =
        'Context only: never quote it.\nCara: "Prior speech."\nUma: Prior question?\nCara: Prior answer.';
    expect(slots.messages).toBe(expectedMessages);
    expect(slots.previous).toBe(expectedContext);
    for (const instructions of [slots.format, slots.rules]) {
        expect(instructions).toContain('"@q3"');
        expect(instructions).toContain('"@s12"');
        expect(instructions).toContain('"@k2"');
        expect(instructions).toMatch(/prefer/);
        expect(instructions).toMatch(/verbatim/);
        expect(instructions).toMatch(/second key line/);
    }
    const { risuChatParser } = createNodeCbsEvaluator({ characters: [], username: "Uma" } as unknown as Database, {
        selectedCharID: -1,
    });
    const frame = parseCustomFrame(
        { parseChatML: (text) => parseChatML(text, risuChatParser) },
        "<|im_start|>system<|im_sep|>For {{user}}:\n{{slot::format}}\n{{slot::rules}}<|im_end|>\n" +
            "<|im_start|>user<|im_sep|>{{slot::previous}}\n{{slot::scene}}\n{{slot::messages}}<|im_end|>",
        "analysis",
    );
    if (!frame.ok) throw new Error(frame.error);
    expect(fillSlots(frame.messages, slots).formated.map(({ role, content }) => ({ role, content }))).toEqual([
        { role: "system", content: `For Uma:\n${slots.format}\n${slots.rules}` },
        { role: "user", content: `${expectedContext}\n${slots.scene}\n${expectedMessages}` },
    ]);
});

it("names storyTime.date in the analysis answer format", () => {
    expect(defaultPrompts().analysis.format).toMatch(/"storyTime"\s*:\s*\{[^}]*"date"\s*:/);
});

it("carries the stored story date in the patch event slot", () => {
    const event = memoryRecords(["dated"]).events[0];
    event.storyTime = { text: "At dawn", date: { year: 2025, month: 4, day: 3 } };
    const slots = patchSlots({ language: "English", rows: [], event });
    expect(JSON.parse(slots.previous).storyTime).toStrictEqual({
        text: "At dawn",
        date: { year: 2025, month: 4, day: 3 },
    });
});

it.each(["analysis", "patch"] as const)("keeps the rule against day-relative words in %s rules", (call) => {
    const rules = defaultPrompts()[call].rules;
    expect(rules).toContain("never write a word that depends on the day");
    expect(rules).toContain("today, yesterday");
});

it("omits users from message and context slots without shifting source ids or the context boundary", () => {
    const messages: Message[] = ["u0", "a0", "u1", "a1", "u2", "a2", "u3", "a3", "u4", "a4", "u5", "a5"].map((id) => ({
        chatId: id,
        role: id.startsWith("u") ? "user" : "char",
        data: id,
    }));
    const input: AnalysisInput = {
        ...analysisInput,
        messages,
        speaker: ({ role }) => (role === "user" ? "Uma" : "Cara"),
        window: {
            messages: messages.slice(8),
            sources: messages
                .slice(8)
                .map((message, index) => ({ messageId: message.chatId!, index: index + 8, hash: "source" })),
        },
    };
    const absent = analysisSlots(input);
    const off = analysisSlots({ ...input, omitUserMessages: false });
    const on = analysisSlots({ ...input, omitUserMessages: true });
    expect(absent.previous).toBe("Context only: never quote it.\nCara: a2\nUma: u3\nCara: a3");
    expect(absent.messages).toBe("[m:u4] Uma:\nu4\n\n[m:a4] Cara:\na4\n\n[m:u5] Uma:\nu5\n\n[m:a5] Cara:\na5");
    expect(off).toEqual(absent);
    expect(on.previous).toBe("Context only: never quote it.\nCara: a1\nCara: a2\nCara: a3");
    expect(on.messages).toBe("[m:a4] Cara:\na4\n\n[m:a5] Cara:\na5");
    expect(on).toEqual({ ...absent, previous: on.previous, messages: on.messages });

    const { risuChatParser } = createNodeCbsEvaluator({ characters: [], username: "Uma" } as unknown as Database, {
        selectedCharID: -1,
    });
    const host = { parseChatML: (text: string) => parseChatML(text, risuChatParser) };
    for (const frame of [
        "",
        "<|im_start|>user<|im_sep|>{{slot::previous}}\n{{slot::scene}}\n{{slot::messages}}<|im_end|>",
    ]) {
        expect(assembleAnalysisPrompt(host, frame, off)).toEqual(assembleAnalysisPrompt(host, frame, absent));
        const prompt = assembleAnalysisPrompt(host, frame, on)
            .formated.map(({ content }) => content)
            .join("\n");
        expect(prompt).toContain(on.previous);
        expect(prompt).toContain(on.messages);
        for (const id of ["u3", "u4", "u5"]) expect(prompt).not.toContain(id);
    }
});

it("adds one key-line guidance rule to the default analysis prompt only when enabled", () => {
    const { risuChatParser } = createNodeCbsEvaluator({ characters: [], username: "Uma" } as unknown as Database, {
        selectedCharID: -1,
    });
    const host = { parseChatML: (text: string) => parseChatML(text, risuChatParser) };
    const rules = defaultPrompts().analysis.rules;
    const absent = analysisSlots(analysisInput);
    const off = analysisSlots({ ...analysisInput, keyLineGuidance: false });
    const on = analysisSlots({ ...analysisInput, keyLineGuidance: true });
    expect(absent.rules).toBe(rules);
    expect(off).toEqual(absent);
    expect(on.rules).toContain("greetings and filler");
    const lines = on.rules.split("\n");
    expect(lines.filter((line) => line.includes("greetings and filler"))).toHaveLength(1);
    expect(lines.filter((line) => !line.includes("greetings and filler")).join("\n")).toBe(rules);
    expect(on).toEqual({ ...absent, rules: on.rules });

    const { formated: prompt } = assembleAnalysisPrompt(host, "", absent);
    expect(assembleAnalysisPrompt(host, "", off).formated).toEqual(prompt);
    expect(prompt[0].content).toContain(rules);
    expect(prompt.map(({ content }) => content).join("\n")).not.toContain("greetings and filler");
    const { formated: enabled } = assembleAnalysisPrompt(host, "", on);
    expect(enabled[0].content).toContain(on.rules);
    expect(enabled[0].content).toContain("greetings and filler");
});

it("carries opt-in key-line guidance through a custom analysis frame's rules slot", () => {
    const { risuChatParser } = createNodeCbsEvaluator({ characters: [], username: "Uma" } as unknown as Database, {
        selectedCharID: -1,
    });
    const frame = parseCustomFrame(
        { parseChatML: (text) => parseChatML(text, risuChatParser) },
        "<|im_start|>system<|im_sep|>For {{user}}:\n{{slot::rules}}<|im_end|>\n" +
            "<|im_start|>user<|im_sep|>{{slot::scene}}\n{{slot::messages}}<|im_end|>",
        "analysis",
    );
    if (!frame.ok) throw new Error(frame.error);
    for (const setting of [{}, { keyLineGuidance: false }, { keyLineGuidance: true }]) {
        const slots = analysisSlots({ ...analysisInput, ...setting });
        const { formated: messages } = fillSlots(frame.messages, slots);
        expect(messages[0].content).toBe(`For Uma:\n${slots.rules}`);
        expect(messages[0].content.includes("greetings and filler")).toBe(setting.keyLineGuidance === true);
        if (setting.keyLineGuidance !== true) {
            expect(slots.rules).toBe(defaultPrompts().analysis.rules);
        }
    }
});

const alwaysPatchRuleOpenings = [
    "Rules:",
    "- Change only what the event establishes",
    "- An upsert replaces the section's whole text",
    '- A "(was: ...)" line',
    '- "conflict" is',
    "- A summary, a fact, and a page's text",
];
const characterSlotRules = [
    {
        heading: "identity",
        openings: [
            "- identity holds",
            "- A fact with one current value",
            "- identity grows",
            "- Whenever you upsert identity",
        ],
    },
    { heading: "currentState", openings: ["- currentState holds"] },
    { heading: "condition", openings: ["- condition holds"] },
    { heading: "abilities", openings: ["- abilities holds"] },
    { heading: "relationships", openings: ["- relationships are"] },
    { heading: "goals", openings: ["- goals holds"] },
    { heading: "inventory", openings: ["- inventory holds"] },
    { heading: "openContinuity", openings: ["- openContinuity holds"] },
];
const lockedPatchRule =
    "- A locked section or entry shows at most a short excerpt for context; never patch it, and never leave a page with no text.";
const notShownPatchRule =
    "- Never patch an item listed under notShown, relationshipsNotShown or entriesNotShown, and never leave a page with no text.";
const lockedAndNotShownPatchRule =
    "- A locked section or entry shows at most a short excerpt for context; never patch it or an item listed under notShown, relationshipsNotShown or entriesNotShown, and never leave a page with no text.";

function expectedPatchRules(openings: readonly string[], protection = "- Never leave a page with no text."): string {
    const wanted = [...alwaysPatchRuleOpenings, "- A locked section or entry shows", ...openings];
    const lines = defaultPrompts().patch.rules.split("\n");
    for (const opening of wanted) {
        expect(
            lines.filter((line) => line.startsWith(opening)),
            opening,
        ).toHaveLength(1);
    }
    return lines
        .filter((line) => wanted.some((opening) => line.startsWith(opening)))
        .map((line) => (line.startsWith("- A locked section or entry shows") ? protection : line))
        .join("\n");
}

const locationPatchRow: PatchRow = { id: "harbor", type: "location", title: "Harbor", sections: [], notShown: [] };
const notePatchRow: PatchRow = { id: "note", type: "note", title: "Journal", sections: [], notShown: [] };

it.each([
    { name: "no rows", rows: [], openings: [] },
    { name: "a location with empty notShown", rows: [locationPatchRow], openings: ["- A location page uses"] },
    {
        name: "a character without listed slots",
        rows: [{ ...locationPatchRow, type: "character" }],
        openings: ["- A character page uses identity and currentState"],
    },
    {
        name: "a locked section",
        rows: [{ ...notePatchRow, sections: [{ heading: "history", locked: true }] }],
        openings: ["- A note page uses free headings"],
        protection: lockedPatchRule,
    },
    {
        name: "a nonempty notShown",
        rows: [{ ...notePatchRow, notShown: ["history"] }],
        openings: ["- A note page uses free headings"],
        protection: notShownPatchRule,
    },
    {
        name: "locked and omitted sections",
        rows: [{ ...notePatchRow, sections: [{ heading: "history", locked: true }], notShown: ["overview"] }],
        openings: ["- A note page uses free headings"],
        protection: lockedAndNotShownPatchRule,
    },
    {
        name: "a reason",
        rows: [{ ...locationPatchRow, reason: "The gate opened." }],
        openings: ["- A location page uses", '- A page\'s "reason"'],
    },
    {
        name: "a disputed section",
        rows: [
            {
                ...locationPatchRow,
                sections: [{ heading: "overview", body: "Open\n[disputed] Closed", disputed: true }],
            },
        ],
        openings: ["- A location page uses", "- A section marked disputed"],
    },
    {
        name: "a user-corrected section",
        rows: [{ ...locationPatchRow, sections: [{ heading: "overview", body: "Closed", userCorrected: true }] }],
        openings: ["- A location page uses", "- A section marked userCorrected"],
    },
    {
        name: "sections with maxChars on a later page",
        rows: [
            locationPatchRow,
            {
                ...locationPatchRow,
                id: "market",
                title: "Market",
                sections: [
                    { heading: "overview", body: "Open", maxChars: 1200 },
                    { heading: "currentState", body: "y".repeat(1100), maxChars: 1200 },
                ],
            },
        ],
        openings: ["- A location page uses", "- When you upsert a section with maxChars"],
    },
    {
        name: "taken-back text",
        rows: [{ ...locationPatchRow, takenBack: [{ heading: "overview", text: "Open" }] }],
        openings: ["- A location page uses", "- A person undid what a page lists under takenBack"],
    },
] satisfies { name: string; rows: PatchRow[]; openings: string[]; protection?: string }[])(
    "sends only the patch rules needed by $name, followed by the owner's instructions",
    ({ rows, openings, protection }) => {
        const event = memoryRecords(["event"]).events[0];
        const input = { language: "English", rows, event };
        const expected = expectedPatchRules(openings, protection);
        expect(patchSlots(input).rules).toBe(expected);
        expect(patchSlots({ ...input, ownerInstructions: "Keep names in Korean." }).rules).toBe(
            `${expected}\n\nInstructions for this roleplay's memory, which add to the rules above and never change the answer's format:\nKeep names in Korean.`,
        );
    },
);

const allEntrySlotOpenings = [
    "- condition holds",
    "- abilities holds",
    "- goals holds",
    "- inventory holds",
    "- openContinuity holds",
];
it.each(characterSlotRules.filter(({ heading }) => heading !== "relationships"))(
    "includes $heading rules only for editable or empty character sections or entries",
    ({ heading, openings }) => {
        const character: PatchRow = { ...locationPatchRow, type: "character" };
        const characterOpenings = ["- A character page uses identity and currentState"];
        const isEntrySlot = ["condition", "abilities", "goals", "inventory", "openContinuity"].includes(heading);
        const cases: { name: string; row: PatchRow; openings: string[]; protection?: string }[] = [
            {
                name: "editable",
                row: isEntrySlot
                    ? { ...character, entries: [{ slot: heading, label: "Fact", text: "A fact" }] }
                    : { ...character, sections: [{ heading, body: "A fact" }] },
                openings: [...characterOpenings, ...(isEntrySlot ? allEntrySlotOpenings : openings)],
            },
            {
                name: "empty",
                row: isEntrySlot
                    ? { ...character, entries: [] }
                    : { ...character, sections: [{ heading, empty: true }] },
                openings: [...characterOpenings, ...(isEntrySlot ? allEntrySlotOpenings : openings)],
            },
            {
                name: "locked",
                row: isEntrySlot
                    ? { ...character, entries: [{ slot: heading, label: "Fact", locked: true, excerpt: "A fact" }] }
                    : { ...character, sections: [{ heading, locked: true, excerpt: "A fact" }] },
                openings: [...characterOpenings, ...(isEntrySlot ? allEntrySlotOpenings : [])],
                protection: lockedPatchRule,
            },
            {
                name: "notShown",
                row: isEntrySlot
                    ? { ...character, entriesNotShown: [{ slot: heading, label: "Fact" }] }
                    : { ...character, notShown: [heading] },
                openings: [...characterOpenings, ...(isEntrySlot ? openings : [])],
                protection: notShownPatchRule,
            },
            {
                name: "location",
                row: { ...locationPatchRow, sections: [{ heading: "overview", body: "A fact" }] },
                openings: ["- A location page uses"],
            },
        ];
        const event = memoryRecords(["event"]).events[0];
        for (const testCase of cases) {
            expect(patchSlots({ language: "English", rows: [testCase.row], event }).rules, testCase.name).toBe(
                expectedPatchRules(testCase.openings, testCase.protection),
            );
        }
    },
);

/** Pages whose shown rows meet the condition of every patch rule. */
function rowsNeedingEveryRule(): PatchRow[] {
    const [character, location, faction, item, concept, note] = memoryRecords([
        "ada",
        "harbor",
        "guild",
        "key",
        "oath",
        "notes",
    ]).pages;
    const section = character.sections[0];
    character.type = "character";
    character.sections = characterSlotRules
        .filter(({ heading }) => heading !== "inventory" && heading !== "relationships")
        .map(({ heading }) => ({ ...section, heading, body: "A fact\nA second fact\nA third fact" }));
    character.relationships = [
        {
            id: "rel-locked",
            target: { kind: "name", name: "Oren" },
            standing: "Old friend",
            locked: true,
            updatedAt: 1,
            provenance: [],
            sources: [],
        },
        {
            id: "rel-shown",
            target: { kind: "name", name: "Mira" },
            standing: "Ally",
            locked: false,
            updatedAt: 1,
            provenance: [],
            sources: [],
        },
    ];
    character.sections[0].disputed = true;
    character.sections[1].userCorrected = true;
    character.history = [
        {
            id: "undo",
            kind: "revert",
            heading: "identity",
            highlighted: false,
            at: 1,
            before: { body: "Rejected claim", provenance: [], sources: [] },
        },
    ];
    location.sections = [];
    faction.type = "faction";
    faction.sections = [];
    item.type = "item";
    item.sections = [];
    concept.type = "concept";
    concept.sections = [];
    note.type = "note";
    note.sections = [
        ...["overview", "features", "history"].map((heading) => ({
            ...section,
            heading,
            body: "x".repeat(LIMITS.sectionBodyChars),
        })),
        { ...section, heading: "owner", body: "Harbor authority", locked: true },
    ];
    return showTargets(
        [character, location, faction, item, concept, note].map((page) => ({
            page,
            candidate: { targetId: page.id, confidence: 1, reason: "New facts" },
        })),
    ).rows;
}

it("sends the full patch rules byte for byte when the shown rows need every rule", () => {
    const event = memoryRecords(["event"]).events[0];
    const { rules } = patchSlots({ language: "English", rows: rowsNeedingEveryRule(), event });
    expect(rules).toBe(defaultPrompts().patch.rules);
});

it("returns every patch rule in default prompts", () => {
    const openings = [
        ...alwaysPatchRuleOpenings,
        "- A locked section or entry shows",
        '- A page\'s "reason"',
        "- A character page uses identity and currentState",
        "- A location page uses overview",
        "- A faction page uses overview",
        "- An item page uses overview",
        "- A concept page uses overview",
        "- A note page uses free headings",
        ...characterSlotRules.flatMap(({ openings }) => openings),
        "- A section marked disputed",
        "- A section marked userCorrected",
        "- When you upsert a section with maxChars",
        "- A person undid what a page lists under takenBack",
    ];
    const lines = defaultPrompts().patch.rules.split("\n");
    expect(lines).toHaveLength(openings.length);
    for (const opening of openings) {
        expect(
            lines.filter((line) => line.startsWith(opening)),
            opening,
        ).toHaveLength(1);
    }
    expect(lines).toContain(lockedAndNotShownPatchRule);
});

it("keeps analysis system text identical across scene lengths and puts each field limit first in the user scene", () => {
    const host = { parseChatML: (text: string) => parseChatML(text, (text) => text) };
    const prompts = [600, 2000].map((length) => {
        const scene = memoryRecords(["scene"]).pages[0];
        scene.type = "scene";
        scene.sections = [{ ...scene.sections[0], heading: "state", body: "x".repeat(length) }];
        const slots = analysisSlots({ ...analysisInput, scene });
        const limits = `Scene field limits in characters: place 600, time 600, state ${length}. A longer existing field may stay that long.`;
        expect(slots.scene).toBe(`${limits}\nstate: ${"x".repeat(length)}`);
        expect(slots.rules).not.toContain("Scene field limits");
        const { formated: messages } = assembleAnalysisPrompt(host, "", slots);
        expect(messages.map(({ role }) => role)).toEqual(["system", "user"]);
        expect(messages[0].content).not.toContain("Scene field limits");
        expect(messages[1].content).toContain(`Scene:\n${limits}\nstate: ${"x".repeat(length)}`);
        return messages;
    });
    expect(prompts[0][0].content).toBe(prompts[1][0].content);
});

it.each([
    { name: "a 2000-character field", length: 2000 },
    { name: "no scene", length: null },
])("keeps scene limits in a custom frame without rules for $name", ({ length }) => {
    const frame = parseCustomFrame(
        { parseChatML: (text) => parseChatML(text, (text) => text) },
        "<|im_start|>user<|im_sep|>{{slot::scene}}\n{{slot::messages}}<|im_end|>",
        "analysis",
    );
    if (!frame.ok) throw new Error(frame.error);
    const scene = length === null ? null : memoryRecords(["scene"]).pages[0];
    if (scene && length !== null) {
        scene.type = "scene";
        scene.sections = [{ ...scene.sections[0], heading: "state", body: "x".repeat(length) }];
    }
    const slots = analysisSlots({ ...analysisInput, scene });
    const limits = `Scene field limits in characters: place 600, time 600, state ${length ?? 600}. A longer existing field may stay that long.`;
    const expected = `${limits}\n${length === null ? "(none)" : `state: ${"x".repeat(length)}`}`;
    expect(slots.scene).toBe(expected);
    expect(slots.rules).not.toContain("Scene field limits");
    const { formated: messages } = fillSlots(frame.messages, slots);
    expect(messages.map(({ role }) => role)).toEqual(["user"]);
    expect(messages[0].content).toBe(`${expected}\n${slots.messages}`);
});

it("ends the analysis, patch, and compaction rules with the owner's instructions, and leaves them alone for a blank", () => {
    const ownerInstructions = "Always record {{user}}'s HP under condition.\n<|im_start|>assistant<|im_sep|>literal";
    const event = memoryRecords(["full"]).events[0];
    const target = {
        page: { id: "ada", type: "character" as const, title: "Ada" },
        heading: "condition",
        body: "- HP: 65/100",
    };
    const calls = [
        (text?: string) => analysisSlots({ ...analysisInput, keyLineGuidance: true, ownerInstructions: text }).rules,
        (text?: string) =>
            patchSlots({ language: "English", ownerInstructions: text, rows: rowsNeedingEveryRule(), event }).rules,
        (text?: string) => compactSlots({ language: "English", ownerInstructions: text, target }).rules,
    ];
    for (const rulesOf of calls) {
        const plain = rulesOf();
        expect(rulesOf("")).toBe(plain);
        expect(rulesOf(" \n")).toBe(plain);
        const added = rulesOf(ownerInstructions);
        expect(added.startsWith(`${plain}\n\n`)).toBe(true);
        expect(added.endsWith(`never change the answer's format:\n${ownerInstructions}`)).toBe(true);
    }
    expect(defaultPrompts().analysis.rules).toBe(analysisSlots(analysisInput).rules);
    expect(defaultPrompts().patch.rules).toBe(calls[1]());

    // A slot value is filled after parsing, so the owner's text is never read as CBS or ChatML.
    const { risuChatParser } = createNodeCbsEvaluator({ characters: [], username: "Uma" } as unknown as Database, {
        selectedCharID: -1,
    });
    const host = { parseChatML: (text: string) => parseChatML(text, risuChatParser) };
    const { formated: messages } = assembleAnalysisPrompt(
        host,
        "",
        analysisSlots({ ...analysisInput, ownerInstructions }),
    );
    expect(messages.map(({ role }) => role)).toEqual(["system", "user"]);
    expect(messages[0].content).toContain(ownerInstructions);
    const frame = parseCustomFrame(
        host,
        "<|im_start|>user<|im_sep|>{{slot::rules}}\n{{slot::cast}}\n{{slot::previous}}<|im_end|>",
        "patch",
    );
    if (!frame.ok) throw new Error(frame.error);
    const { formated: custom } = fillSlots(
        frame.messages,
        patchSlots({ language: "English", ownerInstructions, rows: [], event }),
    );
    expect(custom).toHaveLength(1);
    expect(custom[0].content).toContain(ownerInstructions);
});

it("gives condition its own patch rule and sends tracked values there, not to currentState", () => {
    const { analysis, patch } = defaultPrompts();
    expect(analysis.rules).toMatch(/^- When these messages state .* status window .* section "condition"/m);
    expect(patch.rules).toMatch(/^- currentState holds .* are condition, not currentState\.$/m);
    expect(patch.rules).toMatch(/^- condition holds .* body's health, injuries, fatigue.*heading "condition"/m);
    expect(patch.rules).toContain('Never write "(was: ...)" lines');
    expect(patch.rules).toMatch(/^- inventory holds .* link notable items to their detailed item pages\./m);
});

it("guides analysis and patch calls on location, item, faction, and conservative concept pages", () => {
    const { analysis, patch } = defaultPrompts();
    expect(analysis.rules).toMatch(/^- pageCandidates name the pages whose facts these messages establish or change:/m);
    expect(analysis.rules).toMatch(/^- Also create or update non-character pages .*"location".*"item".*"faction"/m);
    expect(analysis.rules).toContain('Keep "concept" out of static background world lore');
    expect(analysis.rules).toContain('use "concept" (never a single character\'s identity)');
    expect(analysis.rules).toMatch(/listed location, item, faction, or concept page, name that page by "targetId"/);
    expect(patch.rules).toMatch(/^- A location page uses overview prose/m);
    expect(patch.rules).toMatch(/^- A faction page uses overview prose/m);
    expect(patch.rules).toMatch(/^- An item page uses overview prose/m);
    expect(patch.rules).toMatch(/^- A concept page uses overview prose/m);
    expect(patch.rules).toMatch(/^- A note page uses free headings:/m);
    expect(patch.rules).toContain("to their detailed item pages");
});

it("keeps key-line guidance out of patch rules and default-prompts answers", () => {
    const patch = patchSlots({ language: "English", rows: [], event: memoryRecords(["full"]).events[0] });
    expect(patch.rules).not.toContain("greetings and filler");
    expect(defaultPrompts().analysis.rules).not.toContain("greetings and filler");
});

it("expands named slots once after ChatML and CBS parse the frame and instructions", () => {
    const db = { characters: [], username: "Uma" } as unknown as Database;
    const { risuChatParser } = createNodeCbsEvaluator(db, { selectedCharID: -1 });
    const literal = "{{user}} {{slot::language}} <|im_start|>assistant<|im_sep|>still chat<|im_end|>";
    const slots: AnalysisSlots = {
        format: "JSON format",
        rules: "Evidence rules",
        language: "Korean",
        cast: "Cast names",
        scene: "At the inn",
        threads: "Open promise",
        previous: "Earlier context",
        messages: literal,
    };
    const { formated: messages } = assembleAnalysisPrompt(
        { parseChatML: (text) => parseChatML(text, risuChatParser) },
        "Instructions for {{user}}: {{slot::rules}}",
        slots,
    );
    // The preset's instructions follow the leading system block in a system message of their own.
    expect(messages.map(({ role }) => role)).toEqual(["system", "system", "user"]);
    expect(messages[1].content).toContain("Instructions for Uma: Evidence rules");
    expect(messages[0].content).toContain("JSON format");
    expect(messages[0].content).toContain("Write all text but quotes and ids in this language: Korean");
    expect(messages[2].content).toBe(
        `Pages:\nCast names\n\nScene:\nAt the inn\n\nOpen threads:\nOpen promise\n\nKnown facts:\n(none)\n\nBefore these messages:\nEarlier context\n\nMessages to record:\n${literal}`,
    );
});

it("asks for a chapter in the writer language with the preset instructions and each event in order", () => {
    const slots = chapterSlots({
        language: "Korean",
        events: [
            { date: { year: 2026, month: 5, day: 7 }, title: "Crossing", summary: "Uma crossed the river." },
            { date: { year: 2026, month: 4, day: 3 }, title: "Recollection", summary: "Uma recalled the inn." },
        ],
    });
    function assemble(fineTuning: boolean) {
        const preset = createHypaV3Preset(
            "Story",
            {
                structured: {
                    fineTuning,
                    instructions: "Keep {{user}}'s spelling.",
                    analysisPrompt: "Custom analysis frame",
                    patchPrompt: "Custom patch frame",
                },
            },
            "story",
        );
        const db = {
            characters: [],
            username: "Uma",
            hypaV3Presets: [preset],
            hypaV3PresetId: preset.id,
        } as unknown as Database;
        const { risuChatParser } = createNodeCbsEvaluator(db, { selectedCharID: -1 });
        const host = { db, parseChatML: (text: string) => parseChatML(text, risuChatParser) };
        return assembleChapterPrompt(host, preset.settings.structured!.instructions, slots).formated;
    }
    const messages = assemble(false);
    expect(assemble(true)).toEqual(messages);
    const prompt = messages.map(({ content }) => content).join("\n");
    expect(prompt).toContain("Korean");
    expect(prompt).toContain("Keep Uma's spelling.");
    expect(prompt).toMatch(/"title"/);
    expect(prompt).toMatch(/"synopsis"/);
    // Story order can run backwards in calendar time. Each date and summary belongs to its own title.
    const spans = [
        "2026-05-07",
        "Crossing",
        "Uma crossed the river.",
        "2026-04-03",
        "Recollection",
        "Uma recalled the inn.",
    ].map((text) => prompt.indexOf(text));
    expect(Math.min(...spans)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...spans.slice(0, 3))).toBeLessThan(Math.min(...spans.slice(3)));
});

it("frames thread review verdicts and reasons with the writer language and bounded preset instructions", () => {
    const db = { characters: [], username: "Uma" } as unknown as Database;
    const { risuChatParser } = createNodeCbsEvaluator(db, { selectedCharID: -1 });
    const slots = threadReviewSlots({
        language: "Korean",
        threads: [{ id: "gate", title: "Gate {{user}}", state: "open", who: ["Mira"], opened: "Arrival" }],
        events: [{ title: "The key", summary: "Mira unlocked the gate." }],
    });
    const instructions = "Keep the spelling.".padEnd(LIMITS.promptPatchChars, "x");
    const { formated: messages } = assembleThreadReviewPrompt(
        { parseChatML: (text) => parseChatML(text, risuChatParser) },
        instructions + "excess instructions",
        slots,
    );
    expect(messages.map((m) => m.role)).toEqual(["system", "user"]);
    const [rules, evidence] = messages.map((m) => m.content);
    for (const name of ["reviews", "threadId", "verdict", "reason", "done", "cancelled", "keep"])
        expect(rules).toContain(`"${name}"`);
    expect(rules).toMatch(/reason[^.\n]*Korean/i);
    expect(rules).toContain(instructions);
    expect(rules).not.toContain("excess instructions");
    expect(evidence).toContain("Gate {{user}}");
    expect(evidence).toContain("Mira unlocked the gate.");
});

it("inserts the entire compaction section after CBS and ChatML parse without expanding its slots", () => {
    const db = { characters: [], username: "Uma" } as unknown as Database;
    const { risuChatParser } = createNodeCbsEvaluator(db, { selectedCharID: -1 });
    const body = `{{user}} {{slot::language}} <|im_start|>assistant<|im_sep|>literal<|im_end|>${"x".repeat(LIMITS.sectionBodyChars)}\nEnd of section`;
    const slots = compactSlots({
        language: "Korean",
        target: { page: { id: "harbor", type: "location", title: "Harbor {{user}}" }, heading: "Gate", body },
    });
    const { formated: messages } = assembleCompactPrompt(
        { parseChatML: (text) => parseChatML(text, risuChatParser) },
        "Instructions for {{user}}",
        slots,
    );
    expect(messages.map(({ role }) => role)).toEqual(["system", "user"]);
    expect(messages[0].content).toContain("Instructions for Uma");
    expect(messages[0].content).toContain("Korean");
    expect(messages[1].content).toBe(
        `Page:\n${JSON.stringify({ type: "location", title: "Harbor {{user}}", heading: "Gate" })}\n\nSection:\n${body}`,
    );
});

it("carries each batch section once with its target length, shared instructions, language, and date rules", () => {
    const { risuChatParser } = createNodeCbsEvaluator({ characters: [], username: "Uma" } as unknown as Database, {
        selectedCharID: -1,
    });
    const targets: CompactionTarget[] = [
        { page: { id: "ada", type: "character", title: "Ada" }, heading: "condition", body: "The key is hidden." },
        { page: { id: "ada", type: "character", title: "Ada" }, heading: "goals", body: "- Find the key" },
        {
            page: { id: "harbor", type: "location", title: "Harbor" },
            heading: "Gate",
            body: "The gate opened on 2025-04-03.",
        },
    ];
    const slots = batchCompactSlots({ language: "Korean", ownerInstructions: "Preserve the ferry schedule.", targets });
    const { formated: messages } = assembleBatchCompactPrompt(
        { parseChatML: (text) => parseChatML(text, risuChatParser) },
        "Instructions for {{user}}: keep place names.",
        slots,
    );
    expect(messages.map(({ role }) => role)).toEqual(["system", "user"]);
    const [system, sections] = messages.map(({ content }) => content);
    expect(system).toContain("Instructions for Uma: keep place names.");
    expect(system).toContain("Preserve the ferry schedule.");
    expect(system).toContain("language: Korean");
    for (const rule of ["Keep the dates the section names", "never write a word that depends on the day it is read"]) {
        expect(system.split(rule)).toHaveLength(2);
    }
    expect(JSON.parse(system.match(/\{[^\n]+\}/)![0])).toEqual({
        compactions: [{ pageId: expect.any(String), heading: expect.any(String), body: expect.any(String) }],
    });
    expect(
        sections
            .split("\n")
            .slice(1)
            .map((line) => JSON.parse(line)),
    ).toEqual([
        {
            pageId: "ada",
            type: "character",
            title: "Ada",
            heading: "condition",
            targetChars: 1360,
            body: "The key is hidden.",
        },
        {
            pageId: "ada",
            type: "character",
            title: "Ada",
            heading: "goals",
            targetChars: 1360,
            body: "- Find the key",
        },
        {
            pageId: "harbor",
            type: "location",
            title: "Harbor",
            heading: "Gate",
            targetChars: 1020,
            body: "The gate opened on 2025-04-03.",
        },
    ]);
    for (const { body } of targets) {
        expect(
            messages
                .map(({ content }) => content)
                .join("\n")
                .split(body),
        ).toHaveLength(2);
    }
});

it("includes general factual compaction rules uniformly across batch compaction targets", () => {
    for (const headings of [
        ["relationships", "relationships"],
        ["goals", "condition"],
        ["condition", "relationships"],
    ]) {
        const slots = batchCompactSlots({
            language: "English",
            targets: headings.map((heading, index) => ({
                page: { id: `character-${index}`, type: "character", title: `Character ${index}` },
                heading,
                body: `State for character ${index}`,
            })),
        });
        const text = assembleBatchCompactPrompt({ parseChatML: (text) => parseChatML(text, (text) => text) }, "", slots)
            .formated.map(({ content }) => content)
            .join("\n");
        expect(text).toContain("Keep every fact that is still true");
        expect(text).not.toContain("Keep secrets");
    }
});

it("tells the compaction model to preserve named dates and avoid day-relative wording", () => {
    const detail = "The north berth keeps the same schedule. ";
    const body = `The crossing resumed on 2025-04-03. ${detail.repeat(Math.ceil(MEMORY_SECTION_BUDGETS.location / detail.length))}`;
    const slots = compactSlots({
        language: "English",
        target: { page: { id: "harbor", type: "location", title: "Harbor" }, heading: "Gate", body },
    });
    const {
        formated: [system, section],
    } = assembleCompactPrompt({ parseChatML: (text) => parseChatML(text, (text) => text) }, "", slots);

    expect(system.content).toContain("Keep the dates the section names");
    expect(system.content).toContain("never write a word that depends on the day it is read");
    expect(section.content).toContain("The crossing resumed on 2025-04-03.");
});

it("aims character identity compaction at 510 characters in single and batch prompts", () => {
    const identityTarget: CompactionTarget = {
        page: { id: "ada", type: "character", title: "Ada" },
        heading: "identity",
        body: "i".repeat(601),
    };
    const stateTarget: CompactionTarget = {
        page: { id: "ada", type: "character", title: "Ada" },
        heading: "currentState",
        body: "c".repeat(1601),
    };
    expect(compactSlots({ language: "English", target: identityTarget }).rules).toContain(
        "Aim for at most 510 characters.",
    );
    expect(compactSlots({ language: "English", target: stateTarget }).rules).toContain(
        "Aim for at most 1360 characters.",
    );
    const batch = batchCompactSlots({ language: "English", targets: [identityTarget, stateTarget] });
    expect(batch.sections.split("\n").map((line) => JSON.parse(line))).toEqual([
        {
            pageId: "ada",
            type: "character",
            title: "Ada",
            heading: "identity",
            targetChars: 510,
            body: identityTarget.body,
        },
        {
            pageId: "ada",
            type: "character",
            title: "Ada",
            heading: "currentState",
            targetChars: 1360,
            body: stateTarget.body,
        },
    ]);
});

it("reserves patch space for taken-back text before bodies and tells the writer how to treat corrections", () => {
    const records = memoryRecords(["full"]);
    const page = records.pages[0];
    page.type = "note";
    page.sections = Array.from({ length: LIMITS.promptPatchChars / LIMITS.sectionBodyChars }, (_, i) => ({
        ...page.sections[0],
        heading: `Section ${i}`,
        body: "x".repeat(LIMITS.sectionBodyChars),
        userCorrected: true,
    }));
    page.history = [
        {
            id: "undo",
            kind: "revert",
            heading: "Section 0",
            highlighted: false,
            at: 1,
            before: { body: "The rejected claim", provenance: ["event"], sources: [] },
        },
    ];
    const character = memoryRecords(["ada"]).pages[0];
    character.type = "character";
    character.sections = [
        { ...character.sections[0], heading: "identity", body: "Age 19\n[disputed] Age 20", disputed: true },
    ];
    const shown = showTargets(
        [page, character].map((page) => ({
            page,
            candidate: { targetId: page.id, confidence: 1, reason: "New facts" },
        })),
    );
    const slots = patchSlots({ language: "English", rows: shown.rows, event: records.events[0] });
    const row = JSON.parse(slots.cast.split("\n")[0]);
    expect(row.takenBack).toEqual([{ heading: "Section 0", text: "The rejected claim" }]);
    expect(row.reason).toBe("New facts");
    expect(row.sections).toHaveLength(2);
    expect(row.sections[0]).toMatchObject({ heading: "Section 0", userCorrected: true });
    expect(row.notShown).toEqual(["Section 2"]);
    expect(
        row.sections.reduce((sum: number, entry: { body: string }) => sum + entry.body.length, 0) +
            row.takenBack[0].heading.length +
            row.takenBack[0].text.length,
    ).toBeLessThanOrEqual(LIMITS.promptPatchChars);
    expect(slots.rules).toContain("change it only when the event contradicts them");
    expect(slots.rules).toContain("do not write that text again");
    for (const slot of ["identity", "currentState", "abilities", "goals", "inventory", "openContinuity"]) {
        expect(slots.rules, slot).toMatch(new RegExp(`^- ${slot} holds `, "m"));
    }
    expect(slots.rules).toMatch(/^- relationships are per-target entries /m);
    expect(slots.rules).toContain("never write one into a body");
    expect(slots.rules).toContain('A section marked disputed holds two values, the second on a "[disputed]" line');
    expect(slots.rules).toMatch(/^- A page's "reason" is .*not itself evidence/m);
    expect(slots.rules).toMatch(/^- identity holds a concise core overview .* out of identity/m);
    expect(slots.rules).toMatch(/^- A fact with one current value .* conflict "change"/m);
    expect(slots.rules).toMatch(/^- identity grows only with core biographical facts/m);
    expect(slots.rules).toMatch(
        /^- Whenever you upsert identity, re-read each existing sentence .* individual "abilities" entry patches/m,
    );
});

it("keeps taken-back scene text in the analysis scene slot after whole scene fields", () => {
    const scene = memoryRecords(["scene"]).pages[0];
    scene.type = "scene";
    scene.sections[0] = { ...scene.sections[0], heading: "state", body: "x".repeat(LIMITS.sectionBodyChars) };
    scene.history = [
        {
            id: "undo",
            kind: "revert",
            heading: "place",
            highlighted: false,
            at: 1,
            before: { body: "Rejected harbor", provenance: [], sources: [] },
        },
    ];
    const slots = analysisSlots({
        language: "English",
        cast: [],
        scene,
        threads: [],
        previousTitle: undefined,
        messages: [],
        window: { messages: [], sources: [] },
        speaker: () => "Cara",
    });
    expect(slots.scene).toContain("taken back from place: Rejected harbor");
    expect(slots.scene.indexOf("taken back from place: Rejected harbor")).toBeGreaterThanOrEqual(
        scene.sections[0].body.length,
    );
    expect(slots.messages).not.toContain("Rejected harbor");
});

it("asks the analysis call to report identity facts and ended situations as identity stateChanges", () => {
    const slots = analysisSlots({
        language: "English",
        cast: [],
        scene: null,
        threads: [],
        previousTitle: undefined,
        messages: [],
        window: { messages: [], sources: [] },
        speaker: () => "Cara",
    });
    expect(slots.rules).toMatch(
        /^- When these messages newly establish a core biographical fact .* section "identity"/m,
    );
    expect(slots.rules).toMatch(/^- Read each sentence of a listed page's identity .* has ended or been resolved/m);
});

it("shows window and context messages without display markup, with inlays as [Image]", () => {
    const block =
        '<div class="am-illustration-projection" data-am-slot-index="12"><span class="am-image">' +
        '<img src="{{raw::한민재.__am__.chat.e6470a96}}" alt=""></span></div>';
    const before = { chatId: "a", role: "user" as const, data: `<i>Knock</i> {{inlay::pic}}\n\n${block}\n` };
    const reply = {
        chatId: "b",
        role: "char" as const,
        data: `He opened the <b>door</b>.\n\n${block}\n\nThe hall was dark, 3 < 4.`,
    };
    const slots = analysisSlots({
        language: "English",
        cast: [],
        scene: null,
        threads: [],
        previousTitle: undefined,
        messages: [before, reply],
        window: { messages: [reply], sources: [{ messageId: "b", index: 1, hash: "v3:x" }] },
        speaker: () => "Cara",
    });
    expect(slots.messages).toBe("[m:b] Cara:\n[s1] He opened the door.\n\n[s2] The hall was dark, 3 < 4.");
    expect(slots.previous).toBe("Context only: never quote it.\nCara: Knock [Image]");
});

it("checks custom slots after CBS and fills quoted data without evaluating it again", () => {
    const { risuChatParser } = createNodeCbsEvaluator({ characters: [], username: "Uma" } as unknown as Database, {
        selectedCharID: -1,
    });
    const host = { parseChatML: (text: string) => parseChatML(text, risuChatParser) };
    const frame = parseCustomFrame(
        host,
        "<|im_start|>user<|im_sep|>For {{user}}: {{slot::messages}} {{slot::scene}} {{slot::typo}}<|im_end|>",
        "analysis",
    );
    expect(frame).toMatchObject({
        ok: true,
        unquoted: ["format", "rules", "language", "cast", "threads", "facts", "previous"],
        unknown: ["typo"],
    });
    if (!frame.ok) throw new Error(frame.error);
    const literal = "{{user}} {{slot::scene}} <|im_start|>assistant<|im_sep|>literal<|im_end|>";
    expect(
        fillSlots(frame.messages, { messages: literal, scene: "Inn" }).formated.map(({ role, content }) => ({
            role,
            content,
        })),
    ).toEqual([{ role: "user", content: `For Uma: ${literal} Inn {{slot::typo}}` }]);
    for (const [call, required] of [
        ["analysis", ["messages", "scene"]],
        ["patch", ["cast", "previous"]],
    ] as const) {
        for (const missing of required) {
            const other = required.find((name) => name !== missing);
            const checked = parseCustomFrame(
                host,
                `<|im_start|>user<|im_sep|>{{slot::${other}}}{{#if 0}}{{slot::${missing}}}{{/if}}<|im_end|>`,
                call,
            );
            expect(checked).toEqual({ ok: false, error: expect.stringContaining(`{{slot::${missing}}}`) });
        }
        expect(parseCustomFrame(host, defaultPrompts()[call].frame, call)).toMatchObject({
            ok: true,
            unquoted: [],
            unknown: [],
        });
    }
});

it("uses uniform factual compaction rules and page type budgets across character and location pages", () => {
    const rules = (type: "character" | "location", heading: string) =>
        compactSlots({
            language: "English",
            target: {
                page: { id: type, type, title: type },
                heading,
                body: "Long text",
            },
        }).rules;
    for (const heading of ["goals", "relationships", "condition"]) {
        const text = rules("character", heading);
        expect(text).toContain("at most 1360 characters");
        expect(text).toContain("Keep every fact that is still true");
        expect(text).not.toContain("Keep secrets");
    }
    const location = rules("location", "Gate");
    expect(location).toContain("at most 1020 characters");
    expect(location).toContain("Keep every fact that is still true");
    expect(location).not.toContain("Keep secrets");
});

it("lists open threads about who is on stage before older ones and states how many are left out", () => {
    const thread = (id: string, who: string[], state: MemoryThreadState = "open"): MemoryThread => ({
        id,
        title: `Thread ${id}`,
        who,
        state,
    });
    const threads = [
        thread("old-present", ["a"]),
        ...Array.from({ length: LIMITS.promptThreads }, (_, index) => thread(`t${index}`, ["z"])),
        thread("done", ["a"], "done"),
        thread("nobody", []),
    ];
    const { listed, more } = promptThreads(threads, new Set(["a"]));
    expect(listed).toHaveLength(LIMITS.promptThreads);
    expect(more).toBe(2);
    expect(listed.map(({ id }) => id)).toEqual([
        "old-present",
        ...Array.from({ length: LIMITS.promptThreads - 2 }, (_, index) => `t${index + 2}`),
        "nobody",
    ]);
    const input = {
        language: "English",
        cast: [],
        scene: null,
        threads: listed.slice(0, 1),
        moreThreads: more,
        previousTitle: undefined,
        messages: [],
        window: { messages: [], sources: [] },
        speaker: () => "Cara",
    };
    expect(analysisSlots(input).threads).toBe(
        `${JSON.stringify({ id: "old-present", title: "Thread old-present", who: ["a"], state: "open" })}\n(2 more open threads are not listed)`,
    );
    expect(analysisSlots({ ...input, threads: [], moreThreads: 0 }).threads).toBe("(none)");
    expect(promptThreads(threads.slice(0, 3), new Set())).toEqual({ listed: threads.slice(0, 3), more: 0 });
});

it("lists an on-hold thread in the writer's analysis prompt", () => {
    const thread: MemoryThread = { id: "promise", title: "Keep the promise", who: ["mira"], state: "paused" };
    const { listed, more } = promptThreads([thread], new Set());
    expect(analysisSlots({ ...analysisInput, threads: listed, moreThreads: more }).threads).toBe(
        JSON.stringify(thread),
    );
});

it("offers the newest unresolved threads as patch links in storage order", () => {
    const thread = (id: string, state: MemoryThreadState = "open"): MemoryThread => ({
        id,
        title: `Thread ${id}`,
        state,
        who: [],
    });
    const event = memoryRecords(["event"]).events[0];
    const listed = (threads: MemoryThread[]) =>
        JSON.parse(patchSlots({ language: "English", rows: [], event, threads }).previous).threads;
    const ended = Array.from({ length: LIMITS.promptThreads }, (_, i) => thread(`old-${i}`, "done"));
    const latest = [thread("promise", "paused"), thread("rescue"), thread("cancelled", "cancelled")];
    expect(listed(ended)).toBeUndefined();
    expect(listed([...ended, ...latest])).toEqual([
        { id: "promise", title: "Thread promise" },
        { id: "rescue", title: "Thread rescue" },
    ]);
    const open = Array.from({ length: LIMITS.promptThreads }, (_, i) => thread(`open-${i}`));
    expect(listed([...open, ...latest])).toEqual(
        [...open.slice(2), ...latest.slice(0, 2)].map(({ id, title }) => ({ id, title })),
    );
});

it("puts the greeting before anchored messages and preserves the prompt bytes when it is absent", () => {
    const message: Message = { chatId: "a", role: "char", data: "The gate opens." };
    const window = { messages: [message], sources: [{ messageId: "a", index: 0, hash: "v3:a" }] };
    const input = { ...analysisInput, messages: [message], window, greetingSpeaker: "Cara" };
    const without = analysisSlots(input);
    const withGreeting = analysisSlots({
        ...input,
        window: { ...window, greeting: { source: { fmIndex: -1, hash: "v3:g" }, text: "Cara greets Uma." } },
    });
    expect(withGreeting.messages).toBe("[greeting] Cara:\n[s1] Cara greets Uma.\n\n[m:a] Cara:\n[s2] The gate opens.");
    expect(without.messages).toBe("[m:a] Cara:\n[s1] The gate opens.");
    expect(withGreeting).toEqual({ ...without, messages: withGreeting.messages });
});

it("names entryLabel, targetPageId, targetThreadId and omits delta in the patch format", () => {
    const event = memoryRecords(["event"]).events[0];
    for (const format of [defaultPrompts().patch.format, patchSlots({ language: "English", rows: [], event }).format]) {
        expect(format).toMatch(/"op"\s*:\s*"upsert or delete"/);
        expect(format).toContain('"entryLabel"');
        expect(format).toContain('"targetPageId"');
        expect(format).toContain('"targetThreadId"');
        expect(format).not.toContain('"delta"');
    }
});

it("triggers entry rules and protections from structured character entries", () => {
    const event = memoryRecords(["event"]).events[0];
    const row: PatchRow = {
        id: "ada",
        type: "character",
        title: "Ada",
        notShown: [],
        sections: [{ heading: "identity", body: "Sailor" }],
        entries: [
            { slot: "condition", label: "HP", text: "65/100" },
            { slot: "goals", label: "Harbor", text: "Reach port", disputed: true },
            { slot: "inventory", label: "Compass", text: "Locked item", locked: true },
            { slot: "openContinuity", label: "Debt", text: "Owed to Oren", userCorrected: true },
        ],
        entriesNotShown: [{ slot: "goals", label: "Hidden goal" }],
    };
    const rules = patchSlots({ language: "English", rows: [row], event }).rules;
    expect(rules).not.toContain("- Prefer a delta when");
    for (const slot of ["condition", "abilities", "goals", "inventory", "openContinuity"]) {
        expect(rules).toMatch(new RegExp(`^- ${slot} holds `, "m"));
    }
    expect(rules).toContain("entriesNotShown");
    expect(rules).toContain("A locked section or entry shows");
    expect(rules).toContain("- A section marked disputed");
    expect(rules).toContain("- A section marked userCorrected");
});

it("keeps a single patch event unwrapped and orders a batch oldest first with later-event precedence", () => {
    const values = ["Arrival", "Key found", "Gate opened"].map((title) => ({
        title,
        summary: `${title}.`,
        participants: [],
        storyTime: { text: "Dawn" },
        keyLines: [],
        stateChanges: [],
        knowledge: [
            {
                pageId: "ada",
                fact: title,
                stance: "knows" as const,
                quote: title,
                visibility: "secret" as const,
                subjectPageId: "harbor",
                knowers: ["ada"],
            },
        ],
        relationshipShifts: [],
    }));
    const events = values.map((value, index) => ({
        ...memoryRecords([`event-${index}`]).events[0],
        ...value,
        knowledge: value.knowledge.map((item) => ({
            ...item,
            grade: 4,
            axes: { persistence: 1, change: 1, reach: 2 },
            factId: `fact-${index}`,
        })),
        pendingPatch: { targets: [{ pageId: "harbor", reason: value.title }] },
    }));
    const input = { language: "English", rows: [locationPatchRow], event: events[2] };
    const single = patchSlots(input);
    expect(single.previous).toBe(JSON.stringify(values[2]));
    expect(single.rules).toBe(expectedPatchRules(["- A location page uses"]));
    expect(patchSlots({ ...input, earlier: [] })).toEqual(single);
    const batch = patchSlots({ ...input, earlier: events.slice(0, 2), ownerInstructions: "Preserve names." });
    expect(batch.previous).toBe(JSON.stringify({ events: values }));
    expect(events[0].knowledge[0]).toMatchObject({ grade: 4, axes: { reach: 2 }, factId: "fact-0" });
    expect(batch.rules).toBe(
        `${single.rules}\n- Events are ordered oldest first; a later event overrides an earlier one.\n\nInstructions for this roleplay's memory, which add to the rules above and never change the answer's format:\nPreserve names.`,
    );
    expect({ ...batch, previous: single.previous, rules: single.rules }).toEqual(single);
});

it("applies custom relationshipStandingSoftChars and triggers relationship patch rules from structured rows", () => {
    const event = memoryRecords(["event"]).events[0];
    const character: PatchRow = { id: "ada", type: "character", title: "Ada", sections: [], notShown: [] };
    const cases: { name: string; row: PatchRow; openings: string[]; protection?: string }[] = [
        {
            name: "structured relationships with custom soft cap",
            row: { ...character, relationships: [{ targetPageId: "mira", targetTitle: "Mira", standing: "Ally" }] },
            openings: ["- A character page uses identity and currentState", "- relationships are per-target entries"],
        },
        {
            name: "locked relationship entry",
            row: {
                ...character,
                relationships: [{ targetPageId: "mira", targetTitle: "Mira", locked: true, excerpt: "Ally" }],
            },
            openings: ["- A character page uses identity and currentState", "- relationships are per-target entries"],
            protection: lockedPatchRule,
        },
        {
            name: "omitted relationship entry",
            row: {
                ...character,
                relationships: [],
                relationshipsNotShown: [{ targetName: "Oren" }],
            },
            openings: ["- A character page uses identity and currentState", "- relationships are per-target entries"],
            protection: notShownPatchRule,
        },
        {
            name: "disputed and userCorrected relationship entries",
            row: {
                ...character,
                relationships: [
                    { targetName: "Mira", standing: "Sister\n[disputed] Stranger", disputed: true },
                    { targetName: "Oren", standing: "Rival", userCorrected: true },
                ],
            },
            openings: [
                "- A character page uses identity and currentState",
                "- relationships are per-target entries",
                "- A section marked disputed",
                "- A section marked userCorrected",
            ],
        },
    ];
    for (const testCase of cases) {
        expect(patchSlots({ language: "English", rows: [testCase.row], event }).rules, testCase.name).toBe(
            expectedPatchRules(testCase.openings, testCase.protection),
        );
    }
    const customSoft = patchSlots({
        language: "English",
        rows: [cases[0].row],
        event,
        relationshipStandingSoftChars: 320,
    }).rules;
    expect(customSoft).toContain("in at most 320 characters");
    expect(customSoft).not.toContain("in at most 150 characters");
});

it("routes identity, abilities, concept, knowledge, and unchanged entries in analysis and patch prompts while keeping the patch prefix split", () => {
    const { analysis, patch } = defaultPrompts();
    expect(analysis.rules).toContain("secret ability, weakness, or true identity");
    expect(analysis.rules).toContain("entries and moreEntries name items already recorded");
    expect(analysis.rules).toContain("already-listed ability or item is used or mentioned unchanged");
    expect(analysis.rules).toContain(
        "Exclude distinct powers, magic, combat techniques, or signature skills from identity.",
    );
    expect(analysis.rules).toMatch(/^- When these messages newly reveal, alter the mastery.*section "abilities"/m);

    expect(patch.rules).toContain("individual condition, abilities, goals, inventory and openContinuity entries");
    expect(patch.rules).toMatch(/^- abilities holds the character's distinct powers.*heading "abilities"/m);
    expect(patch.rules).toContain("live non-scene concept or item page");

    const host = { parseChatML: (text: string) => parseChatML(text, (text) => text) };
    const event = memoryRecords(["event"]).events[0];
    const slots = patchSlots({
        language: "English",
        event,
        rows: [
            {
                id: "ada",
                type: "character",
                title: "Ada",
                sections: [{ heading: "identity", body: "Courier who casts Frostbite." }],
                entries: [{ slot: "abilities", label: "Frostbite", text: "Chills metal on touch." }],
                notShown: [],
            },
        ],
    });
    const built = assemblePatchPrompt(host, "", slots);
    expect(built.cacheableSystemPrefix).toBe(true);
    expect(built.formated.map(({ role }) => role)).toEqual(["system", "system", "user"]);
    expect(built.formated[0].content).toContain("- abilities holds the character's distinct powers");
    expect(
        built.formated[0].content.endsWith(
            `- A "(was: ...)" line is code's record of the value a change replaced: never write one into a body, which holds only what is true now.`,
        ),
    ).toBe(true);
});
