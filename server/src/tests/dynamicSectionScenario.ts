import type { loreBook } from "../../../shared/database.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import type { PromptItem } from "../../../shared/prompt.ts";
import type { MemoryPage, MemoryRelationship } from "../../../shared/structuredMemory.ts";
import { dynamicSectionEntries } from "../prompt/dynamicSection.ts";
import type { Entry } from "./assembleHarness.ts";
import { charPage, loreEntry, placementHarness, settledEvent } from "./placementHarness.ts";

// A chat whose template puts the `dynamic` card in front of the history, as a sliding history window needs:
// rules, long-term memory, the fixed lorebook (its always-active entry), the section, then the chat. The
// section starts at the size of a long role-play, about 24,000 tokens of ongoing details (Ada's
// relationships) and about 11,000 of keyword lore, one character a token. The sizes are an example of
// that shape: no limit of the product depends on them.

export const RULES = "Rules";
/** Rules, long-term memory, the lorebook card, the section, the whole history. */
export const SECTION_IN_FRONT_OF_CHAT: PromptItem[] = [
    { type: "plain", type2: "normal", role: "system", text: RULES },
    { type: "memory" },
    { type: "lorebook" },
    { type: "dynamic" },
    { type: "chat", rangeStart: 0, rangeEnd: "end" },
];
/** The same template without the `dynamic` card: memory and lore as their own cards send them. */
export const WITHOUT_DYNAMIC_CARD = SECTION_IN_FRONT_OF_CHAT.filter(({ type }) => type !== "dynamic");

/** `count` words of `stem` with a digit, so that a text's tokens are its characters and no two texts repeat. */
export const words = (stem: string, count: number) =>
    Array.from({ length: count }, (_, at) => `${stem}${at % 7}`).join(" ");

export const PEOPLE = 40;
/** The name of the `index`th person Ada knows. */
export const personName = (index: number) => `Person${String.fromCharCode(65 + index)}x`;
/** Ada's standing with the `index`th person as the chat starts: about 600 tokens each. */
export const firstStanding = (index: number) => words(`s${index}w`, 100);

const relationship = (index: number, standing: string): MemoryRelationship => ({
    id: `rel-${index}`,
    target: { kind: "page", pageId: `p${index}` },
    standing,
    locked: false,
    updatedAt: 1,
    provenance: [],
    sources: [],
});

/** The always-shown page that long-term memory holds. */
export const KEEPER = charPage("keeper", "Keeper", "Keeps the harbor", "always");
/** The people Ada knows, each on stage with no text of their own beyond a short identity. */
export const PEOPLE_PAGES = Array.from({ length: PEOPLE }, (_, index) =>
    charPage(`p${index}`, personName(index), "x", "auto"),
);
export const ada = (standings: readonly string[]): MemoryPage => ({
    ...charPage("ada", "Ada", "Lighthouse keeper", "auto"),
    relationships: standings.map((standing, index) => relationship(index, standing)),
});

/** The fixed lorebook entry the lorebook card sends on every send. */
export const HARBOR = loreEntry(words("harbor", 300), { id: "harbor", alwaysActive: true, key: "" });
export const KEYED = 10;
/** The `index`th keyword entry, about 1,100 tokens, active while a message says `key<index>`. */
export const keyed = (index: number, content = words(`lore${index}x`, 140)): loreBook =>
    loreEntry(content, { id: `l${index}`, key: `key${index}` });
/** The entry that turns on later in the chat, and off and on again. */
export const LATE = loreEntry(words("late", 140), { id: "late", key: "keylate" });
/** Every keyword entry that is on from the first send. */
export const KEYS = Array.from({ length: KEYED }, (_, index) => `key${index}`).join(" ");

type HarnessOptions = Parameters<typeof placementHarness>[0];
export type ScenarioHarness = ReturnType<typeof scenarioChat>;
export type Sent = Awaited<ReturnType<ReturnType<typeof placementHarness>["send"]>>;
export type SendOptions = NonNullable<Parameters<ReturnType<typeof placementHarness>["send"]>[1]>;

/**
 * The chat before its first send. `section` is the compaction policy over the defaults; the scenario runs
 * the defaults. Each `next` adds the last reply and a new user message, then sends `text` as that message.
 */
export function scenarioChat(options: Partial<HarnessOptions> & { lore?: loreBook[] } = {}) {
    let standings = Array.from({ length: PEOPLE }, (_, index) => firstStanding(index));
    let extraPages: MemoryPage[] = [];
    let lore = options.lore ?? [HARBOR, ...Array.from({ length: KEYED }, (_, index) => keyed(index)), LATE];
    const messages: Entry[] = [
        { chatId: "u1", role: "user", data: "first" },
        { chatId: "a1", role: "char", data: "Ada looks at the sea." },
        { chatId: "u2", role: "user", data: "" },
    ];
    const h = placementHarness({
        template: SECTION_IN_FRONT_OF_CHAT,
        pages: [KEEPER, ada(standings), ...PEOPLE_PAGES],
        stage: ["ada", ...PEOPLE_PAGES.map(({ id }) => id)],
        section: {},
        maxContext: 100_000,
        loreBookToken: 20_000,
        loreCacheMode: "split",
        aiModel: "claude-sonnet-4-5-20250929",
        messages,
        ...options,
        lore,
    });
    h.host.db.automaticCachePoint = true;
    h.setLaneTargets({ flow: 4000, pages: 30_000, events: 0, evidence: 0, threads: 400 });
    const pages = () => h.setPages([KEEPER, ada(standings), ...PEOPLE_PAGES, ...extraPages]);
    let turn = 2;
    return {
        ...h,
        /** Adds the last reply and a new user message, then sends. */
        next(text: string, send: SendOptions = {}, reply = `Ada nods ${turn + 1}.`) {
            turn += 1;
            h.addMessages(
                { chatId: `a${turn}`, role: "char", data: reply },
                { chatId: `u${turn}`, role: "user", data: "" },
            );
            return h.send(text, send);
        },
        /** The writer changed Ada's standing with the `index`th person. */
        setStanding(index: number, standing: string) {
            standings = standings.map((text, at) => (at === index ? standing : text));
            pages();
        },
        standing: (index: number) => standings[index],
        /** Adds pages beside the keeper and the cast. */
        setExtraPages(next: MemoryPage[]) {
            extraPages = next;
            pages();
        },
        /** A person set the `index`th person's page to `never`: Ada's relationship with them may not be sent. */
        hidePerson(index: number) {
            h.setPages([
                KEEPER,
                ada(standings),
                ...PEOPLE_PAGES.map((page, at) => (at === index ? { ...page, contextMode: "never" as const } : page)),
                ...extraPages,
            ]);
        },
        setLore(next: loreBook[]) {
            lore = next;
            h.setLore(next);
        },
        lore: () => lore,
        /** The reply of the turn that just passed, for an event's source. */
        recordEvent(id: string, summary: string, source: string) {
            h.setEvents([settledEvent(id, summary, h.chat.message as Entry[], [source])]);
        },
        /** Fills the history with long messages, so that its oldest part no longer fits behind the section. */
        lengthenHistory(count: number) {
            h.addMessages(
                ...Array.from({ length: count }, (_, at) => ({
                    chatId: `long${at}`,
                    role: at % 2 ? ("char" as const) : ("user" as const),
                    data: words(`long${at}w`, 300),
                })),
            );
        },
    };
}

/** Where the section stands in a send's prompt, and its entries as the send hands them over to commit. */
export function sectionOf(sent: Sent) {
    const entries = sent.section ? dynamicSectionEntries(sent.section) : [];
    const start = entries.length > 0 ? sent.formated.findIndex(({ content }) => content === entries[0].content) : -1;
    return { entries, start, end: start === -1 ? -1 : start + entries.length - 1 };
}

/** The indexes of the entries a cache marker stands on. */
export const markedIndexes = (formated: readonly OpenAIChat[]): number[] =>
    formated.flatMap((entry, index) => (entry.cachePoint ? [index] : []));

export const bare = (formated: readonly OpenAIChat[]) => formated.map(({ role, content }) => ({ role, content }));

/** The text each numbered update of a section adds, keyed by its ordinal. */
export const updateBodies = (sent: Sent): string[] =>
    sectionOf(sent)
        .entries.map(({ content }) => content.match(/<Update (\d+)>\n([^]*)\n<\/Update \1>/)?.[2])
        .filter((body): body is string => body !== undefined);

/** One send of the scenario: its name, then what it sent. */
export type ScenarioSend = { name: ScenarioStep; sent: Sent };
export type ScenarioStep =
    "initial" | "relationship" | "newLore" | "keywordGoneAndEvent" | "reactivated" | "unchanged" | "historyTrimmed";

/** The changed standing of the relationship step. */
export const CHANGED_STANDING = "Distrusts her since the storm";
export const CHANGED_PERSON = 3;
export const EVENT_SUMMARY = "The storm broke the lamp";

/**
 * The seven sends of a role-play session in order: the first send, one relationship changed, a keyword
 * entry turned on, that keyword gone while the writer recorded the last reply's event, the same entry back,
 * a turn that changed nothing, then a turn whose history no longer fits whole behind the section.
 */
export async function runScenario(h = scenarioChat(), everySend: SendOptions = {}): Promise<ScenarioSend[]> {
    const sends: ScenarioSend[] = [];
    const step = async (name: ScenarioStep, sent: Promise<Sent>) => {
        sends.push({ name, sent: await sent });
    };
    await step("initial", h.send(KEYS, everySend));
    h.setStanding(CHANGED_PERSON, CHANGED_STANDING);
    await step("relationship", h.next(KEYS, everySend));
    await step("newLore", h.next(`${KEYS} keylate`, everySend));
    h.recordEvent("storm", EVENT_SUMMARY, "a4");
    await step("keywordGoneAndEvent", h.next(KEYS, everySend));
    await step("reactivated", h.next(`${KEYS} keylate`, everySend));
    await step("unchanged", h.next(`${KEYS} keylate`, everySend));
    h.lengthenHistory(60);
    await step("historyTrimmed", h.next(`${KEYS} keylate`, everySend));
    return sends;
}
