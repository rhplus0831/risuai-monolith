import type { DynamicCompactionPolicy } from "../../../shared/dynamicCompaction.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import type { PromptItem } from "../../../shared/prompt.ts";
import type { MemoryPage, MemoryRelationship } from "../../../shared/structuredMemory.ts";
import { dynamicSectionEntries } from "../prompt/dynamicSection.ts";
import { charPage, loreEntry, placementHarness } from "./placementHarness.ts";

// One chat sent five times through assembly with automatic cache points on, its `dynamic` card's section
// continued from send to send: composed, patched for a changed relationship, patched for a new lorebook
// entry, sent again unchanged, then compacted on request. The assembly and the provider request tests
// read the same sends.

const rules: PromptItem = { type: "plain", type2: "normal", role: "system", text: "Rules" };
const memoryCard: PromptItem = { type: "memory" };
const loreCard: PromptItem = { type: "lorebook" };
const dynamic: PromptItem = { type: "dynamic" };

/** The rules, long-term memory, the lorebook card, the section, then the whole history. */
export const SECTION_BEFORE_CHAT: PromptItem[] = [
    rules,
    memoryCard,
    loreCard,
    dynamic,
    { type: "chat", rangeStart: 0, rangeEnd: "end" },
];
/** The same front, the history up to the last message, the section, then that message. */
export const SECTION_BEFORE_LAST_MESSAGE: PromptItem[] = [
    rules,
    memoryCard,
    loreCard,
    { type: "chat", rangeStart: 0, rangeEnd: -1 },
    dynamic,
    { type: "chat", rangeStart: -1, rangeEnd: "end" },
];
/** The same front, the first two messages, the section, then the rest of the history. */
export const SECTION_BEHIND_FIXED_HISTORY: PromptItem[] = [
    rules,
    memoryCard,
    loreCard,
    { type: "chat", rangeStart: 0, rangeEnd: 2 },
    dynamic,
    { type: "chat", rangeStart: 2, rangeEnd: "end" },
];

/** The section in front of the chat, with a cache card behind the `dynamic` card: the template places its own marker. */
export const SECTION_WITH_CACHE_CARD: PromptItem[] = [
    ...SECTION_BEFORE_CHAT.slice(0, 4),
    { type: "cache", name: "", depth: 1, role: "all" },
    ...SECTION_BEFORE_CHAT.slice(4),
];

/** No limit compacts by itself, so only the request does. */
const UNLIMITED: Partial<DynamicCompactionPolicy> = {
    patchCount: null,
    itemChanges: null,
    stalePercent: null,
    patchTokens: null,
    onCacheExpiry: false,
};

const mist = loreEntry("Mist", { id: "mist", alwaysActive: true, key: "" });
const hail = loreEntry("Hail", { id: "hail", key: "hail" });
const withBen = (standing: string): MemoryRelationship => ({
    id: "with-ben",
    target: { kind: "name", name: "Ben" },
    standing,
    locked: false,
    updatedAt: 1,
    provenance: [],
    sources: [],
});
const ada = (standing: string): MemoryPage => ({
    ...charPage("ada", "Ada", "Lighthouse keeper", "always"),
    relationships: [withBen(standing)],
});
const ben = charPage("ben", "Ben", "Pilot", "auto");

type HarnessOptions = Parameters<typeof placementHarness>[0];
type Harness = ReturnType<typeof placementHarness>;
type Sent = Awaited<ReturnType<Harness["send"]>>;
type SendOptions = NonNullable<Parameters<Harness["send"]>[1]>;

/** The five sends in order, each named after what changed since the last one. */
export type SendName = "initial" | "relationship" | "lorebook" | "unchanged" | "compacted";

export type SectionSend = {
    name: SendName;
    formated: OpenAIChat[];
    report: Sent["sectionReport"];
    /** The section's entries as the send hands them over to commit; none where it sent no section. */
    entries: { role: string; content: string }[];
    /** Where the section's first entry stands in `formated`, and its last; -1 without a section. */
    start: number;
    end: number;
};

function located(name: SendName, sent: Sent): SectionSend {
    const entries = sent.section ? dynamicSectionEntries(sent.section) : [];
    const start = entries.length > 0 ? sent.formated.findIndex(({ content }) => content === entries[0].content) : -1;
    return {
        name,
        formated: sent.formated,
        report: sent.sectionReport,
        entries,
        start,
        end: start === -1 ? -1 : start + entries.length - 1,
    };
}

/**
 * The five sends, in `SendName` order. `prepare` sees the harness before the first send, for a setting the
 * options do not carry, and `everySend` goes to each send. Every send after the first adds the last reply and
 * a new user message.
 */
export async function sendSectionTurns(
    options: Partial<HarnessOptions> = {},
    prepare: (harness: Harness) => void = () => {},
    everySend: SendOptions = {},
): Promise<SectionSend[]> {
    const h = placementHarness({
        template: SECTION_BEFORE_CHAT,
        lore: [mist],
        pages: [ada("Trusts him"), ben],
        section: UNLIMITED,
        aiModel: "claude-sonnet-4-5-20250929",
        messages: [
            { chatId: "u1", role: "user", data: "first" },
            { chatId: "a1", role: "char", data: "Ben waits." },
            { chatId: "u2", role: "user", data: "fog" },
        ],
        ...options,
    });
    h.host.db.automaticCachePoint = true;
    prepare(h);
    let turn = 2;
    const next = (text: string, send: SendOptions = {}) => {
        turn += 1;
        h.addMessages(
            { chatId: `a${turn}`, role: "char", data: `Ben nods ${turn}.` },
            { chatId: `u${turn}`, role: "user", data: "" },
        );
        return h.send(text, { ...everySend, ...send });
    };
    const sends: SectionSend[] = [located("initial", await h.send("fog", everySend))];
    h.setPages([ada("Distrusts him"), ben]);
    sends.push(located("relationship", await next("quiet")));
    h.setLore([mist, hail]);
    sends.push(located("lorebook", await next("hail")));
    sends.push(located("unchanged", await next("hail")));
    sends.push(located("compacted", await next("hail", { compact: true })));
    return sends;
}

/** The indexes of the entries a cache marker stands on. */
export const markedIndexes = (formated: readonly OpenAIChat[]): number[] =>
    formated.flatMap((entry, index) => (entry.cachePoint ? [index] : []));
