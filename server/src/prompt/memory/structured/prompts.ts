import { truncateCheckpointText as clampText } from "../../../../../shared/chatCheckpoints.ts";
import { eligibleHistory } from "../../../../../shared/contextReport.ts";
import type { Message } from "../../../../../shared/database.ts";
import type { OpenAIChat } from "../../../../../shared/openai.ts";
import {
    MEMORY_KNOWLEDGE_STANCES,
    MEMORY_PAGE_TYPES,
    MEMORY_PATCH_CONFLICTS,
    MEMORY_THREAD_STATES,
    type CharacterSectionSlot,
    type MemoryPage,
    type MemoryFact,
    type MemoryStoryDate,
    type MemoryThread,
    formatStoryDate,
    memorySectionBudget,
    memorySceneFieldLimit,
    memoryThreadEnded,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    type StructuredMemoryDefaultPromptsAnswer,
    memoryWriterReads,
} from "../../../../../shared/structuredMemory.ts";
import type { MemoryEventWrite } from "../../../data/memoryStore.ts";
import type { MemoryHost } from "../host.ts";
import type { CompactionTarget } from "./compact.ts";
import { type CastRow, PROMPT_TAKEN_BACK, revertEntries, SCENE_SECTIONS } from "./pages.ts";
import { type PatchRow, sectionTargetChars } from "./patches.ts";
import { quoteTags, shownText, type QuoteTags } from "./quoteTags.ts";
import type { WriterWindow } from "./window.ts";

/**
 * Writer, chapter, and thread review prompts use ChatML frames with named slots and the task host's parser.
 * The frame and the preset's `instructions` go through ChatML and CBS. The slot values are filled in
 * afterwards, in one pass over the parsed messages, so chat and model text never reach CBS and cannot
 * start a ChatML message, and a value that holds a slot's name stays as it is.
 *
 * Under the preset's `fineTuning`, its `analysisPrompt` and `patchPrompt` are the whole frame of their
 * call (`parseCustomFrame`): the same parser and the same filling, with `instructions` left out, since
 * the person writes the frame. A custom frame is checked after CBS and before filling, so a CBS branch
 * cannot hide a slot: it must quote the call's required slots, because a call without its messages or
 * its pages has nothing to validate against. Code owns the compaction, chapter, and review frames in both modes
 * and defines what the slots hold, so the answer's validation is the same whatever the frame.
 * The preset's `keyLineGuidance` adds one rule to the analysis `rules` slot, including in a custom frame
 * that quotes it. Patch rules follow the listed rows; default-prompts answers keep the full rules.
 * Scene field limits start the analysis `scene` slot, so the analysis rules do not depend on the scene.
 * Only the `messages` slot tags quotable segments; the parser resolves answer references to source text.
 * The owner's own instructions (`structuredMemoryInstructionsOverride`) end the `rules` slot of the
 * analysis, patch, and compaction calls (`withOwnerInstructions`), so a custom frame that quotes the slot
 * carries them too. They are a slot value: filled after parsing, bounded, and never read as CBS or ChatML.
 * Chapter and review calls have no rules slot.
 *
 * The analysis prompt's size is a cost on every recorded turn: its fixed parts stay short and everything
 * it lists is bounded. Only `messages` is not, because a quote must be found in a read message's whole text.
 * The default single-event patch frame fits in the reserved margin. The writer checks the run's byte size
 * for custom patch frames and batches with pending events. Compaction prompts hold a chunk of sections
 * bounded by body length, or one larger section, and stay out of stored runs.
 */

/** The analysis prompt's slot names, in the default frame's order. */
export const ANALYSIS_SLOT_NAMES = [
    "format",
    "rules",
    "language",
    "cast",
    "scene",
    "threads",
    "facts",
    "previous",
    "messages",
] as const;

/** The patch prompt's slot names: the same names, where `cast` is its pages and `previous` the event. */
export const PATCH_SLOT_NAMES = ["format", "rules", "language", "cast", "previous"] as const;

/** The slots a custom frame must quote, by call: what the call records, and what its answer is checked against. */
export const REQUIRED_SLOT_NAMES = {
    analysis: ["messages", "scene"],
    patch: ["cast", "previous"],
} as const satisfies Record<"analysis" | "patch", readonly string[]>;

/** The prompt's named inputs. */
export type AnalysisSlots = Record<Exclude<(typeof ANALYSIS_SLOT_NAMES)[number], "facts">, string> & { facts?: string };

/** The patch prompt's named inputs. */
export type PatchSlots = Record<(typeof PATCH_SLOT_NAMES)[number], string>;

/** The compaction prompt's named inputs: `page` says what the section is, and `section` is its body. */
export type CompactSlots = Record<"format" | "rules" | "language" | "page" | "section", string>;

/** The batch compaction prompt lists each section with its identity, target length, and body. */
export type BatchCompactSlots = Record<"format" | "rules" | "language" | "sections", string>;

/** What the slots are written from. */
export type AnalysisInput = {
    language: string;
    pageCandidatesLimit?: number;
    /** Adds the key-line selection rule to the analysis rules slot. */
    keyLineGuidance?: boolean;
    /** The owner's own instructions, which end the rules slot. */
    ownerInstructions?: string;
    /** Leaves user messages out of the window text and earlier context. */
    omitUserMessages?: boolean;
    /** The pages to list (`castSlice`). */
    cast: readonly CastRow[];
    scene: MemoryPage | null;
    /** The open threads to show (`promptThreads`). */
    threads: readonly MemoryThread[];
    /** The open threads left out, which the slot states so the model knows the list is not all of them. */
    moreThreads?: number;
    facts?: readonly MemoryFact[];
    moreFacts?: number;
    /** The last recorded event's title. */
    previousTitle: string | undefined;
    /** The chat's stored messages. */
    messages: readonly Message[];
    window: WriterWindow;
    /** The same tagged text and values the writer uses for replay and parsing. */
    tags?: QuoteTags;
    /** A message's speaker label. */
    speaker(message: Message): string;
    /** The solo owner's name for the greeting, independent of message speaker attribution. */
    greetingSpeaker?: string;
};

/** What the patch slots are written from. */
export type PatchInput = {
    language: string;
    /** The owner's own instructions, which end the rules slot. */
    ownerInstructions?: string;
    rows: readonly PatchRow[];
    /** Stored threads in creation order, including ended ones. */
    threads?: readonly Pick<MemoryThread, "id" | "title" | "state">[];
    relationshipStandingSoftChars?: number;
    /** The event as admitted, so nothing unverified reaches a page. */
    event: MemoryEventWrite;
    /** Pending events with at least one target in `rows`, in storage order before `event`. */
    earlier?: readonly MemoryEventWrite[];
};

/** What the compaction slots are written from. */
export type CompactInput = {
    language: string;
    /** The owner's own instructions, which end the rules slot. */
    ownerInstructions?: string;
    target: CompactionTarget;
};

/** A batch shares the single call's instructions and language. */
export type BatchCompactInput = Omit<CompactInput, "target"> & { targets: readonly CompactionTarget[] };

const SLOT_TOKEN_REGEX = /{{slot::([a-z]+)}}/g;
/** What an empty list shows, so the model does not read it as a gap in the prompt. */
export const NONE = "(none)";

const FORMAT = (
    pageCandidatesLimit: number = LIMITS.pageCandidates,
) => `Answer with one JSON object and nothing else, with exactly these fields:
{
  "title": "a short title",
  "summary": "what happened, at most ${LIMITS.eventSummaryChars} characters",
  "participants": ["page id"],
  "storyTime": { "text": "when this happens in the story, or empty", "date": "YYYY-MM-DD, or MM-DD with no year stated; only a date the messages state" },
  "keyLines": [{ "speaker": "speaker label", "text": "quote" }],
  "stateChanges": [{ "pageId": "page id", "section": "what changed", "before": "old value", "after": "new value", "quote": "quote" }],
  "knowledge": [{ "pageId": "page id of who learned it", "fact": "the fact, or empty when reusing factId", "factId": "optional known fact id", "visibility": "common or secret, optional", "subjectPageId": "optional page this fact is about", "stance": "${MEMORY_KNOWLEDGE_STANCES.join(" or ")}", "quote": "quote", "knowers": ["page id, only on a secret"], "axes": { "persistence": 0, "change": 0, "reach": 0 } }],
  "relationshipShifts": [{ "from": "page id", "to": "page id", "direction": "how it moved", "note": "why" }],
  "openThreads": {
    "add": [{ "title": "a new promise or open question", "who": ["page id"] }],
    "close": ["id of a thread this resolves"],
    "transitions": [{ "threadId": "thread id", "to": "${MEMORY_THREAD_STATES.join(" or ")}" }]
  },
  "axes": { "persistence": 0, "change": 0, "reach": 0 },
  "pageCandidates": [
    { "targetId": "page id", "reason": "what changes on it", "confidence": 0.9 },
    { "create": { "type": "${MEMORY_PAGE_TYPES.filter((type) => type !== "scene").join(" or ")}", "title": "its name", "aliases": ["another name"] }, "reason": "why it needs a page", "confidence": 0.9 }
  ],
  "scene": { "participants": ["page id"], "place": "where it is now", "placePageId": "location page id, or empty", "time": "when it is now", "state": "what is going on now" }
}
For keyLines.text and every quote, prefer "@q3" or "@s12", or copy verbatim; a quote can also use "@k2" for this answer's second key line.
Axes score how long it lasts, how much it changes, and how many it touches.
Empty lists stay as []. At most ${LIMITS.keyLinesPerEvent} keyLines, ${LIMITS.stateChangesPerEvent} stateChanges, ${LIMITS.knowledgePerEvent} knowledge, ${LIMITS.relationshipShiftsPerEvent} relationshipShifts, ${LIMITS.threadsPerEvent} of each thread list, and ${pageCandidatesLimit} pageCandidates.
"scene" is null when nothing about it changed; a blank field keeps what the scene says.`;

/** For every call that writes text a later send reads: analysis, patch, and compaction. */
const RELATIVE_DAY_WORDING =
    "never write a word that depends on the day it is read (today, yesterday, tomorrow, tonight, this morning, last night).";
const RELATIVE_DAY_RULE = `- A summary, a fact, and a page's text are read long after they are written: ${RELATIVE_DAY_WORDING} Name the date when the event has one, otherwise the time of day or what it followed.`;

const RULES = `Rules:
- Reuse a listed factId for an existing fact to add knowers, upgrade "believes" to "knows", or promote "secret" to "common". Never invent a factId. A reused fact may leave fact empty.
- Set visibility to "secret" for knowledge limited to particular holders, listing their page ids in knowers; use "common" for public knowledge. subjectPageId names the page the fact is about, which may differ from who learned it. When who knows or does not know a character's secret ability, weakness, or true identity matters, record that awareness in knowledge (visibility "secret" or "common", subjectPageId naming that character).
- A key line's text and every "quote" is preferably a tag reference ("@q3", "@s12"), or a verbatim copy. A "quote" can also use "@k2" for this answer's second key line. Under "Messages to record", [q3] / [s12] stand before the segments they name and are not part of the text: leave marks out of copies. An @q reference gives speech without its quotation marks.
- A copy is verbatim from one message under "Messages to record", at most ${LIMITS.keyLineChars} characters: never reworded, never joined across messages or across an [Image] mark, never taken from the context.
- Page and thread ids come only from the lists shown. Never invent an id: a lasting subject with no listed page gets a "create" in pageCandidates, and its exact title stands in for its id in this answer. Leave out the rest.
- pageCandidates name the pages whose facts these messages establish or change: a listed page by "targetId", a new one by "create". Confidence runs from 0 to 1 and reflects how clearly these messages establish lasting facts worth keeping on a page (use 0.8+ when the criteria below are clearly met, lower for passing mentions). A page's entries and moreEntries name items already recorded on it; do not nominate a page in pageCandidates merely because an already-listed ability or item is used or mentioned unchanged.
- Also create or update non-character pages when these messages establish or change lasting facts about them, even when no character field references their id: "location" for a named, recurring, or detailed place with features or state changes (leave generic passing places such as a hallway or street in scene.place alone); "item" for a unique or story-significant object, artifact, clue, or key gear whose properties, owner, or state matter (leave ordinary belongings, consumables, and money in a character's inventory); "faction" for an active organization, group, family, or guild with goals, members, or standing in the story. Keep "concept" out of static background world lore, but use "concept" (never a single character's identity) for a shared rule, magic or power law, contract term, or phenomenon established in play that governs multiple characters or later scenes.
- When these messages establish new facts or change the state, features, owner, or members of a listed location, item, faction, or concept page, name that page by "targetId" in pageCandidates and note what changed in "reason".
- Each axis is an integer from 0 to ${LIMITS.axisMax}.
- A scene field never repeats a text listed as taken back unless the messages establish it again.
- When these messages newly establish a core biographical fact about who a listed character is (name or real name, age, species or nature, family, occupation or affiliation, key appearance, origin or background, who now owns or is responsible for them, where they now live, or that a situational role such as customer, visitor or patient has ended) that the page's identity summary lacks or contradicts, report it in stateChanges with section "identity", the quote that establishes it, and name that page in pageCandidates. Exclude distinct powers, magic, combat techniques, or signature skills from identity.
- Read each sentence of a listed page's identity against these messages: when a sentence describes a situation, condition or role that these messages show has ended or been resolved, report it in stateChanges with section "identity", a quote that establishes the end, and name that page in pageCandidates.
- When these messages state a listed character's bodily condition (health, an injury, fatigue, a lasting physical change) or a value the story tracks for them, as in a status window (HP, MP, a level, a stat, a gauge, a counter; not what they carry, own or owe), report it in stateChanges with section "condition", the values that now hold in "after", the quote that states them, and name that page in pageCandidates. An "after" holds at most ${LIMITS.factChars} characters: give a longer status window further stateChanges, each with its own quote, the values that changed first.
- When these messages newly reveal, alter the mastery, limits or cost of, or permanently remove a listed character's own distinct power, magic, combat skill, or innate capability not already covered by entries or moreEntries, report it in stateChanges with section "abilities", the quote that establishes it, and name that character page in pageCandidates.
- storyTime.date is the calendar date a message under "Messages to record" states, as in a status line or header: "2025년 4월 3일" is "2025-04-03", "10월 15일" with no year is "10-15". When the messages state several, use the last. Never calculate or guess one, never take it from the context, and leave it out for a calendar that is not year, month and day.
${RELATIVE_DAY_RULE}`;

const KEY_LINE_GUIDANCE_RULE =
    "- Choose as key lines the ones that carry a decision, a promise, a revealed fact, or a feeling; leave out greetings and filler.";

const PATCH_FORMAT = `Answer with one JSON object and nothing else:
{ "patches": [{ "pageId": "page id", "heading": "section heading or entry slot", "entryLabel": "short item name, for an entry slot", "targetPageId": "optional live page link for an entry, or relationship target", "targetThreadId": "optional listed thread id for an entry", "targetName": "listed target name, only for an existing unlinked relationship", "op": "upsert or delete", "body": "the whole current value, on an upsert", "conflict": "${MEMORY_PATCH_CONFLICTS.join(" or ")}, when it replaces a value", "was": "the value it replaces", "confidence": 0.9 }] }
For structured entries, name one item per patch using heading and entryLabel. For relationships, name one target per patch with targetPageId or an already-listed targetName.
At most ${LIMITS.patchesPerCall} patches, each body at most ${LIMITS.sectionBodyChars} characters. With nothing to change, answer { "patches": [] }.`;

type PatchRuleCondition =
    | CharacterSectionSlot
    | "locked"
    | "notShown"
    | "reason"
    | "character"
    | "location"
    | "faction"
    | "item"
    | "concept"
    | "note"
    | "disputed"
    | "userCorrected"
    | "maxChars"
    | "takenBack";

/** Last rule of the default patch's stable leading system block. */
const PATCH_STABLE_END = `- A "(was: ...)" line is code's record of the value a change replaced: never write one into a body, which holds only what is true now.`;

/** The full rules and each call's selection share this order and wording. */
function renderPatchRules(
    keep: (condition: PatchRuleCondition) => boolean,
    relationshipStandingSoftChars: number = LIMITS.relationshipStandingSoftChars,
): string {
    return [
        `Rules:`,
        `- Change only what the event establishes, on the pages listed. A section you do not name stays as it is.`,
        `- An upsert replaces the section's whole text, so repeat what stays true in it.`,
        keep("locked")
            ? keep("notShown")
                ? `- A locked section or entry shows at most a short excerpt for context; never patch it or an item listed under notShown, relationshipsNotShown or entriesNotShown, and never leave a page with no text.`
                : "- A locked section or entry shows at most a short excerpt for context; never patch it, and never leave a page with no text."
            : keep("notShown")
              ? "- Never patch an item listed under notShown, relationshipsNotShown or entriesNotShown, and never leave a page with no text."
              : "- Never leave a page with no text.",
        keep("reason") &&
            `- A page's "reason" is the analysis call's note of what changes on it: a lead to check against the event, not itself evidence.`,
        keep("character") &&
            `- A character page uses identity and currentState prose, relationships, and individual condition, abilities, goals, inventory and openContinuity entries. A heading marked empty has no text yet.`,
        keep("location") &&
            `- A location page uses overview prose for lasting nature, history and setting, currentState prose for present condition and events, and individual features and occupants entries. Patch each entry with its slot in heading, a concise entryLabel, op "upsert" or "delete", and its current value in body, aiming for at most ${LIMITS.entryTextSoftChars} characters, with no "(was: ...)" lines. Optionally link targetPageId to a live non-scene page other than this page and targetThreadId to a listed thread. Leave locked or entriesNotShown entries untouched.`,
        keep("faction") &&
            `- A faction page uses overview prose for lasting nature and history, currentState prose for present condition and events, and individual members and goals entries. Patch each entry with its slot in heading, a concise entryLabel, op "upsert" or "delete", and its current value in body, aiming for at most ${LIMITS.entryTextSoftChars} characters, with no "(was: ...)" lines. Optionally link targetPageId to live non-scene member or target pages other than this page and targetThreadId to a listed thread where relevant. Leave locked or entriesNotShown entries untouched.`,
        keep("item") &&
            `- An item page uses overview prose for lasting nature and history, currentState prose for present condition and events, and individual properties and holders entries. Patch each entry with its slot in heading, a concise entryLabel, op "upsert" or "delete", and its current value in body, aiming for at most ${LIMITS.entryTextSoftChars} characters, with no "(was: ...)" lines. Optionally link targetPageId to live non-scene holders or related pages other than this page and targetThreadId to a listed thread where relevant. Leave locked or entriesNotShown entries untouched.`,
        keep("concept") &&
            `- A concept page uses overview prose for its nature, rules prose for how it works, and individual examples entries. Patch each entry with its slot in heading, a concise entryLabel, op "upsert" or "delete", and its current value in body, aiming for at most ${LIMITS.entryTextSoftChars} characters, with no "(was: ...)" lines. Optionally link targetPageId to a live non-scene page other than this page and targetThreadId to a listed thread where relevant. Leave locked or entriesNotShown entries untouched.`,
        keep("note") &&
            `- A note page uses free headings: keep a small set of reusable headings and update them in place instead of creating a new heading every turn.`,
        keep("identity") &&
            `- identity holds a concise core overview (at most 2–4 sentences) of who the character is: name, what they are (species, occupation, affiliation, standing in the world), key appearance, background, and defining personality traits. Keep situational roles (currentState), bodily state or stats (condition), distinct powers, magic, skills or special capabilities (abilities), belongings (inventory), and shared world rules (concept pages) out of identity. When the event shows a situational role has ended, upsert identity without it, keeping core biographical facts; mention the past role only as background when it still matters.
- A fact with one current value (a version number, a rank or title, an affiliation, an age) is replaced by the new value, with conflict "change", when the event establishes that the same character's own value moved on. A recollection of an old value, another character's value, or a plan establishes nothing and changes identity nothing.
- identity grows only with core biographical facts (age, family, occupation, affiliation, real name, origin, species or nature, key appearance, who now owns or is responsible for them, where they now live): upsert identity with that fact added and existing core facts kept within 2–4 sentences; it loses a sentence only when the event shows it is no longer true, such as a customer, visitor or patient role that has ended, or a place they have left for good.
- Whenever you upsert identity, re-read each existing sentence against the event and the page's currentState: keep core biographical facts, drop ended situational roles with conflict "change" (keeping a past situation only as background when it still explains who the character is), and if identity currently contains distinct power or skill descriptions while abilities is editable, move those powers into individual "abilities" entry patches instead of keeping a skill catalog inside identity.`,
        keep("currentState") &&
            `- currentState holds what is true of the character right now: where they are, what they are doing, how they feel. An upsert replaces it with the present state and keeps nothing that has passed. The state of their body and the values the story tracks for them are condition, not currentState.`,
        keep("condition") &&
            `- condition holds the body's health, injuries, fatigue, lasting physical changes and tracked values such as HP, MP, levels, stats or counters. Patch each item individually with heading "condition", a concise short item name in entryLabel, op "upsert" or "delete", and its concise current value in body, aiming for at most ${LIMITS.entryTextSoftChars} characters. Never write "(was: ...)" lines. Optionally link targetPageId to a live non-scene page other than this character, and targetThreadId to a listed thread id. Leave locked or entriesNotShown entries untouched.`,
        keep("abilities") &&
            `- abilities holds the character's distinct powers, magic, combat skills, innate capabilities or signature techniques; update an item when its mastery, cost or limit changes, and delete it only when permanently lost. Patch each item individually with heading "abilities", a concise short name in entryLabel, op "upsert" or "delete", and its concise current effect and limits in body, aiming for at most ${LIMITS.entryTextSoftChars} characters. Never write "(was: ...)" lines. Optionally link targetPageId to a live non-scene concept or item page other than this character, and targetThreadId to a listed thread id. Leave locked or entriesNotShown entries untouched.`,
        keep("relationships") &&
            `- relationships are per-target entries under a character's relationships list: patch one target per patch with heading "relationships", op "upsert" or "delete", and targetPageId (for a live non-scene page other than the character) or targetName (only to update or delete an already listed unlinked target; never create a new targetName). Keep each standing focused on current standing in at most ${relationshipStandingSoftChars} characters; never write "(was: ...)" lines in a standing, and leave locked or omitted entries untouched.`,
        keep("goals") &&
            `- goals holds what the character is pursuing; delete an item once reached or given up. Patch each item individually with heading "goals", a concise short item name in entryLabel, op "upsert" or "delete", and its concise current value in body, aiming for at most ${LIMITS.entryTextSoftChars} characters. Never write "(was: ...)" lines. Optionally link targetPageId to a live non-scene page other than this character, and targetThreadId to a listed thread id. Leave locked or entriesNotShown entries untouched.`,
        keep("inventory") &&
            `- inventory holds what the character carries or owns, including money; delete items lost, spent or given away, and link notable items to their detailed item pages. Patch each item individually with heading "inventory", a concise short item name in entryLabel, op "upsert" or "delete", and its concise current value in body, aiming for at most ${LIMITS.entryTextSoftChars} characters. Never write "(was: ...)" lines. Optionally link targetPageId to a live non-scene page other than this character, and targetThreadId to a listed thread id. Leave locked or entriesNotShown entries untouched.`,
        keep("openContinuity") &&
            `- openContinuity holds unresolved details such as debts, promises or things left behind; delete an item once resolved. Patch each item individually with heading "openContinuity", a concise short item name in entryLabel, op "upsert" or "delete", and its concise current value in body, aiming for at most ${LIMITS.entryTextSoftChars} characters. Never write "(was: ...)" lines. Optionally link targetPageId to a live non-scene page other than this character, and targetThreadId to a listed thread id. Leave locked or entriesNotShown entries untouched.`,
        PATCH_STABLE_END,
        keep("disputed") &&
            `- A section marked disputed holds two values, the second on a "[disputed]" line, because an earlier event contradicted the first without settling it. When the event shows which is true, upsert the section with that one value and no "[disputed]" line; otherwise leave the section as it is.`,
        keep("userCorrected") &&
            `- A section marked userCorrected holds a person's words: change it only when the event contradicts them.`,
        keep("maxChars") &&
            `- When you upsert a section with maxChars, keep what is true now, drop repetition and details the story has moved past, and stay within maxChars characters.`,
        keep("takenBack") &&
            `- A person undid what a page lists under takenBack: do not write that text again, and do not delete a section marked deleted there.`,
        `- "conflict" is "change" when the story moved on from the old value, and "contradiction" when both cannot be true and the story does not say why, with "confidence" from 0 to 1 that the new value is right.`,
        RELATIVE_DAY_RULE,
    ]
        .filter((line) => line !== false)
        .join("\n");
}

const PATCH_RULES = renderPatchRules(() => true);

/** Row-specific rules, with later events winning in a batch. */
function patchRulesFor(rows: readonly PatchRow[], several: boolean, relationshipStandingSoftChars?: number): string {
    const characters = rows.filter((row) => row.type === "character");
    const sections = rows.flatMap((row) => row.sections);
    const editable = new Set(
        characters.flatMap((row) =>
            row.sections.flatMap((section) => ("body" in section || "empty" in section ? [section.heading] : [])),
        ),
    );
    const conditions: Record<PatchRuleCondition, boolean> = {
        locked: rows.some(
            (row) =>
                row.sections.some((section) => "locked" in section) ||
                (row.relationships?.some((rel) => "locked" in rel) ?? false) ||
                (row.entries?.some((entry) => "locked" in entry) ?? false),
        ),
        notShown: rows.some(
            (row) =>
                row.notShown.length > 0 ||
                (row.relationshipsNotShown?.length ?? 0) > 0 ||
                (row.entriesNotShown?.length ?? 0) > 0,
        ),
        reason: rows.some((row) => row.reason !== undefined),
        character: characters.length > 0,
        location: rows.some((row) => row.type === "location"),
        faction: rows.some((row) => row.type === "faction"),
        item: rows.some((row) => row.type === "item"),
        concept: rows.some((row) => row.type === "concept"),
        note: rows.some((row) => row.type === "note"),
        identity: editable.has("identity"),
        currentState: editable.has("currentState"),
        condition:
            editable.has("condition") ||
            characters.some(
                (row) => row.entries !== undefined || row.entriesNotShown?.some((entry) => entry.slot === "condition"),
            ),
        abilities:
            editable.has("abilities") ||
            characters.some(
                (row) => row.entries !== undefined || row.entriesNotShown?.some((entry) => entry.slot === "abilities"),
            ),
        relationships: characters.some((row) => row.relationships !== undefined),
        goals:
            editable.has("goals") ||
            characters.some(
                (row) => row.entries !== undefined || row.entriesNotShown?.some((entry) => entry.slot === "goals"),
            ),
        inventory:
            editable.has("inventory") ||
            characters.some(
                (row) => row.entries !== undefined || row.entriesNotShown?.some((entry) => entry.slot === "inventory"),
            ),
        openContinuity:
            editable.has("openContinuity") ||
            characters.some(
                (row) =>
                    row.entries !== undefined || row.entriesNotShown?.some((entry) => entry.slot === "openContinuity"),
            ),
        disputed: rows.some(
            (row) =>
                row.sections.some((section) => "disputed" in section && section.disputed === true) ||
                (row.relationships?.some((rel) => "disputed" in rel && rel.disputed === true) ?? false) ||
                (row.entries?.some((entry) => "disputed" in entry && entry.disputed === true) ?? false),
        ),
        userCorrected: rows.some(
            (row) =>
                row.sections.some((section) => "userCorrected" in section && section.userCorrected === true) ||
                (row.relationships?.some((rel) => "userCorrected" in rel && rel.userCorrected === true) ?? false) ||
                (row.entries?.some((entry) => "userCorrected" in entry && entry.userCorrected === true) ?? false),
        ),
        maxChars: sections.some((section) => "maxChars" in section && section.maxChars !== undefined),
        takenBack: rows.some((row) => row.takenBack !== undefined),
    };
    const rules = renderPatchRules((condition) => conditions[condition], relationshipStandingSoftChars);
    return several ? `${rules}\n- Events are ordered oldest first; a later event overrides an earlier one.` : rules;
}

const COMPACT_FORMAT = `Answer with one JSON object and nothing else:
{ "body": "the section's whole shorter text" }`;

const BATCH_COMPACT_FORMAT = `Answer with one JSON object and nothing else:
{ "compactions": [{ "pageId": "the section's pageId", "heading": "the section's heading", "body": "the section's whole shorter text" }] }
Return one item per section. Copy each section's pageId and heading exactly.`;

const COMPACT_GENERAL_RULES = `- Keep every fact that is still true and each current value, and add nothing.
- Drop repetition and superseded "(was: ...)" lines first.`;
const COMPACT_DATE_RULE = `- Keep the dates the section names and ${RELATIVE_DAY_WORDING}`;

/** Compaction aims below the section's budget. */
function compactRules(type: MemoryPage["type"], heading?: string): string {
    const rules = COMPACT_GENERAL_RULES;
    const budget = memorySectionBudget(type, 0, heading);
    return `Rules:\n${rules}\n${COMPACT_DATE_RULE}\n- Aim for at most ${sectionTargetChars(budget)} characters.`;
}

/**
 * `rules` with the owner's own instructions after them, under a line that says what they may not change:
 * the answer's shape and the ids and quotes code checks. Blank instructions leave `rules` as they are.
 */
function withOwnerInstructions(rules: string, ownerInstructions: string | undefined): string {
    const text = ownerInstructions?.trim() ?? "";
    return text === ""
        ? rules
        : `${rules}

Instructions for this roleplay's memory, which add to the rules above and never change the answer's format:
${text}`;
}

/** The default frame, with the preset's text after the fixed instructions. */
function analysisFrame(instructions: string): string {
    const added = instructions.trim() === "" ? "" : `\n\n${instructions.trim()}`;
    return `<|im_start|>system<|im_sep|>You keep the memory of a long roleplay. Record what the messages to record establish, and nothing else.

{{slot::format}}

{{slot::rules}}

Write all text but quotes and ids in this language: {{slot::language}}${added}<|im_end|>
<|im_start|>user<|im_sep|>Pages:
{{slot::cast}}

Scene:
{{slot::scene}}

Open threads:
{{slot::threads}}

Known facts:
{{slot::facts}}

Before these messages:
{{slot::previous}}

Messages to record:
{{slot::messages}}<|im_end|>`;
}

/**
 * The preset's text as the patch, compaction and chapter frames add it, cut to `promptPatchChars`,
 * which is what keeps the patch prompt within the run's margin.
 */
function addedInstructions(instructions: string): string {
    const text = clampText(instructions.trim(), LIMITS.promptPatchChars);
    return text === "" ? "" : `\n\n${text}`;
}

/** The patch call's frame: the same shape, with its pages and the event in place of the chat. */
function patchFrame(instructions: string): string {
    return `<|im_start|>system<|im_sep|>You keep the pages of a long roleplay's memory. Update them to say what the event establishes, and nothing else.

{{slot::format}}

{{slot::rules}}

Write all text but ids in this language: {{slot::language}}${addedInstructions(instructions)}<|im_end|>
<|im_start|>user<|im_sep|>Pages:
{{slot::cast}}

Event:
{{slot::previous}}<|im_end|>`;
}

/** The compaction call's frame: the same shape, with one section of one page and nothing else. */
function compactFrame(instructions: string): string {
    return `<|im_start|>system<|im_sep|>You keep the pages of a long roleplay's memory. Make one section of a page shorter without changing what it says.

{{slot::format}}

{{slot::rules}}

Write all text but ids in this language: {{slot::language}}${addedInstructions(instructions)}<|im_end|>
<|im_start|>user<|im_sep|>Page:
{{slot::page}}

Section:
{{slot::section}}<|im_end|>`;
}

/** Several sections share a call, with identities in the answer so partial results stay independent. */
function batchCompactFrame(instructions: string): string {
    return `<|im_start|>system<|im_sep|>You keep the pages of a long roleplay's memory. Make each listed section shorter without changing what it says.

{{slot::format}}

{{slot::rules}}

Write all text but ids and headings in this language: {{slot::language}}${addedInstructions(instructions)}<|im_end|>
<|im_start|>user<|im_sep|>Sections:
{{slot::sections}}<|im_end|>`;
}

/**
 * The last recorded event and the earlier eligible messages the writer reads, which it may not quote.
 * Locate the window's start before filtering, then take the last `contextMessages` read messages before it.
 */
function previousSlot(input: AnalysisInput): string {
    const eligible = eligibleHistory(input.messages).messages;
    const first = eligible.findIndex(({ chatId }) => chatId === input.window.sources[0]?.messageId);
    const context = eligible
        .slice(0, Math.max(0, first))
        .filter((message) => memoryWriterReads(message, input))
        .slice(-LIMITS.contextMessages);
    const lines = [
        ...(input.previousTitle !== undefined ? [`Last recorded event: ${input.previousTitle}`] : []),
        ...context.map(
            (message) => `${input.speaker(message)}: ${clampText(shownText(message), LIMITS.contextMessageChars)}`,
        ),
    ];
    return lines.length === 0 ? NONE : `Context only: never quote it.\n${lines.join("\n")}`;
}

/**
 * What the scene slot lists of what a person took back of the scene, newest first, `PROMPT_TAKEN_BACK` at
 * most: each line says so itself, because the text alone is what a prompt from before the revert shows as
 * the scene.
 */
export function sceneTakenBackLines(scene: MemoryPage | null): string[] {
    const headings: readonly string[] = SCENE_SECTIONS;
    return (scene ? revertEntries(scene) : [])
        .flatMap(({ heading, before }) =>
            before && headings.includes(heading)
                ? [`taken back from ${heading}: ${clampText(before.body, LIMITS.promptSectionSummaryChars)}`]
                : [],
        )
        .slice(0, PROMPT_TAKEN_BACK);
}

/**
 * Rewrite limits come first, then whole scene fields to preserve handwritten detail, then taken-back text.
 */
function sceneSlot(scene: MemoryPage | null): string {
    const limits = `Scene field limits in characters: ${SCENE_SECTIONS.map((heading) => `${heading} ${memorySceneFieldLimit(scene?.sections.find((section) => section.heading === heading)?.body.length ?? 0)}`).join(", ")}. A longer existing field may stay that long.`;
    const lines = SCENE_SECTIONS.flatMap((heading) => {
        const body = scene?.sections.find((section) => section.heading === heading)?.body;
        return body ? [`${heading}: ${body}`] : [];
    });
    if (scene?.participants?.length) {
        lines.push(`participants: ${JSON.stringify(scene.participants)}`);
    }
    if (scene?.placePageId) {
        lines.push(`placePageId: ${JSON.stringify(scene.placePageId)}`);
    }
    return `${limits}\n${[...lines, ...sceneTakenBackLines(scene)].join("\n") || NONE}`;
}

/**
 * The open threads the analysis prompt lists, `promptThreads` at most, in list order: first those naming
 * someone on `stage`, the scene's attendance, newest first, then the rest newest first. The writer can
 * close only a thread it is shown, so the threads whose people are present come before older ones that
 * would otherwise hold the newest places for good; `more` counts the open threads left out.
 */
export function promptThreads(
    threads: readonly MemoryThread[],
    stage: ReadonlySet<string>,
): { listed: MemoryThread[]; more: number } {
    const open = threads.filter(({ state }) => !memoryThreadEnded(state));
    const ranked = open
        .map((thread, index) => ({ thread, index, present: thread.who.some((id) => stage.has(id)) }))
        .toSorted((a, b) => Number(b.present) - Number(a.present) || b.index - a.index)
        .slice(0, LIMITS.promptThreads)
        .toSorted((a, b) => a.index - b.index);
    return { listed: ranked.map(({ thread }) => thread), more: open.length - ranked.length };
}

/** The greeting's first entry, from text already shown and tagged; no normalization runs again. */
export const greetingEntry = (speaker: string, text: string) => `[greeting] ${speaker}:\n${text}`;

/** What a window message's entry in the `messages` slot starts with; entries are a blank line apart. */
export const messageEntryLabel = (messageId: string) => `[m:${messageId}] `;

/**
 * The slot values of one recording. Only messages the writer reads supply window and context text;
 * each window message keeps its own source id. A greeting is listed first with its solo owner's name.
 * Shown text has display markup removed and inlays as `[Image]`; only the window gets quote tags.
 * Filling after ChatML and CBS parsing prevents that text becoming prompt syntax.
 * The scene slot starts with each field's rewrite limit. The rules optionally guide key-line selection
 * and end with the owner's own instructions.
 */
export function analysisSlots(input: AnalysisInput): Required<AnalysisSlots> {
    const tags = input.tags ?? quoteTags(input.window, input);
    const titles = new Map(input.cast.map(({ id, title }) => [id, title]));
    const factsSlot =
        [
            ...(input.facts ?? []).map(
                (fact) =>
                    `[${fact.id}] (${fact.visibility}) ${fact.subjectPageId ? `[about: ${titles.get(fact.subjectPageId) ?? fact.subjectPageId}] ` : ""}${fact.fact} — knowers: ${fact.holders.map((holder) => `${titles.get(holder.pageId) ?? holder.pageId}${holder.stance === "believes" ? "(believes)" : ""}`).join(", ")}`,
            ),
            ...(input.moreFacts ? [`(${input.moreFacts} more facts not listed)`] : []),
        ].join("\n") || NONE;
    return {
        format: FORMAT(input.pageCandidatesLimit),
        rules: withOwnerInstructions(
            input.keyLineGuidance ? [RULES, KEY_LINE_GUIDANCE_RULE].join("\n") : RULES,
            input.ownerInstructions,
        ),
        language: input.language,
        cast: input.cast.map((row) => JSON.stringify(row)).join("\n") || NONE,
        scene: sceneSlot(input.scene),
        threads:
            [
                ...input.threads.map(({ id, title, who, state }) => JSON.stringify({ id, title, who, state })),
                ...(input.moreThreads ? [`(${input.moreThreads} more open threads are not listed)`] : []),
            ].join("\n") || NONE,
        facts: factsSlot,
        previous: previousSlot(input),
        messages: [
            ...(tags.greeting !== undefined ? [greetingEntry(input.greetingSpeaker ?? "", tags.greeting)] : []),
            ...input.window.messages.flatMap((message, index) =>
                tags.messages[index] !== undefined
                    ? [
                          `${messageEntryLabel(input.window.sources[index].messageId)}${input.speaker(message)}:\n${tags.messages[index]}`,
                      ]
                    : [],
            ),
        ].join("\n\n"),
    };
}

/** The slot values of one patch call. */
export function patchSlots({
    language,
    ownerInstructions,
    rows,
    event,
    earlier = [],
    relationshipStandingSoftChars,
    threads = [],
}: PatchInput): PatchSlots {
    const listed = threads.filter(({ state }) => !memoryThreadEnded(state)).slice(-LIMITS.promptThreads);
    const events = [...earlier, event].map(
        ({ title, summary, participants, storyTime, keyLines, stateChanges, knowledge, relationshipShifts }) => ({
            title,
            summary,
            participants,
            storyTime,
            keyLines,
            stateChanges,
            knowledge: knowledge.map(({ grade, axes, factId, ...evidence }) => evidence),
            relationshipShifts,
        }),
    );
    return {
        format: PATCH_FORMAT,
        rules: withOwnerInstructions(
            patchRulesFor(rows, events.length > 1, relationshipStandingSoftChars),
            ownerInstructions,
        ),
        language: clampText(language, LIMITS.labelChars),
        cast: rows.map((row) => JSON.stringify(row)).join("\n"),
        previous: JSON.stringify({
            ...(events.length === 1 ? events[0] : { events }),
            ...(listed.length
                ? {
                      threads: listed.map(({ id, title }) => ({
                          id,
                          title: clampText(title, LIMITS.threadTitleChars),
                      })),
                  }
                : {}),
        }),
    };
}

/** The slot values of one compaction call. */
export function compactSlots({ language, ownerInstructions, target }: CompactInput): CompactSlots {
    const { page, heading, body } = target;
    const { type, title } = page;
    return {
        format: COMPACT_FORMAT,
        rules: withOwnerInstructions(compactRules(type, heading), ownerInstructions),
        language: clampText(language, LIMITS.labelChars),
        page: JSON.stringify({ type, title, heading }),
        section: body,
    };
}

/** Every section shares the same preservation rules and its own target length. */
export function batchCompactSlots({ language, ownerInstructions, targets }: BatchCompactInput): BatchCompactSlots {
    const rules = ["Rules for every section:", COMPACT_DATE_RULE, COMPACT_GENERAL_RULES];
    rules.push("- For every section, aim for at most its targetChars characters.");
    return {
        format: BATCH_COMPACT_FORMAT,
        rules: withOwnerInstructions(rules.join("\n"), ownerInstructions),
        language: clampText(language, LIMITS.labelChars),
        sections: targets
            .map(({ page: { id, type, title }, heading, body }) =>
                JSON.stringify({
                    pageId: id,
                    type,
                    title,
                    heading,
                    targetChars: sectionTargetChars(memorySectionBudget(type, 0, heading)),
                    body,
                }),
            )
            .join("\n"),
    };
}

type PromptEvent = { date?: MemoryStoryDate; title: string; summary: string };

/** One JSON row per event, in story order, with the same text and date its mark covers. */
export function chapterSlots({ language, events }: { language: string; events: readonly PromptEvent[] }) {
    return {
        language: clampText(language, LIMITS.labelChars),
        events: events
            .map(({ date, title, summary }) =>
                JSON.stringify({ date: date ? formatStoryDate(date) : null, title, summary }),
            )
            .join("\n"),
    };
}

/** Threads with their references resolved to titles, followed by recent events in chapter order. */
export function threadReviewSlots({
    language,
    threads,
    events,
}: {
    language: string;
    threads: readonly (Pick<MemoryThread, "id" | "title" | "state" | "who"> & { opened: string | null })[];
    events: readonly PromptEvent[];
}) {
    return {
        ...chapterSlots({
            language,
            events: events.slice(-LIMITS.threadReviewEvents).map(({ date, title, summary }) => ({
                date,
                title: clampText(title, LIMITS.eventTitleChars),
                summary: clampText(summary, LIMITS.eventSummaryChars),
            })),
        }),
        threads: threads
            .map(({ id, title, state, who, opened }) =>
                JSON.stringify({
                    id,
                    title: clampText(title, LIMITS.threadTitleChars),
                    state,
                    who: who.slice(0, LIMITS.pageRefsPerItem).map((name) => clampText(name, LIMITS.labelChars)),
                    opened: opened === null ? null : clampText(opened, LIMITS.eventTitleChars),
                }),
            )
            .join("\n"),
    };
}

export type SlotOccurrence = { name: string; text: string };
export type FilledPrompt = {
    formated: OpenAIChat[];
    slotOccurrences: SlotOccurrence[];
    /** Only a default builder in this run can identify the first system block as a cache candidate. Never stored. */
    cacheableSystemPrefix?: true;
};

/** Fill the parsed messages in one pass and keep each nonempty slot insertion. */
export function fillSlots(messages: readonly OpenAIChat[], slots: Record<string, string>): FilledPrompt {
    const slotOccurrences: SlotOccurrence[] = [];
    const formated = messages.map((message) => ({
        ...message,
        content: message.content.replace(SLOT_TOKEN_REGEX, (token, name: string) => {
            if (!Object.hasOwn(slots, name)) return token;
            const text = slots[name];
            if (text !== "" && text !== NONE) slotOccurrences.push({ name, text });
            return text;
        }),
    }));
    return { formated, slotOccurrences };
}

/** `frame` parsed with its slots in place, then the slots filled in one pass. */
function assemblePrompt<Slots extends Record<string, string>>(
    host: Pick<MemoryHost, "parseChatML">,
    frame: string,
    slots: Slots,
): FilledPrompt {
    // Each frame starts with a ChatML marker, so it always parses.
    return fillSlots(host.parseChatML(frame)!, slots);
}

/**
 * Split only a default writer frame, after parsing once so preset CBS keeps its original context.
 * The boundary is located in the template, before slot values can quote it. Patch rules split inside
 * their slot; the full rules insertion and all data-slot occurrences stay intact for usage accounting.
 * A + B (no added separator) equals the old single system message: B retains the original newlines.
 * Public default-prompts frames keep only public slots and remain valid custom frames, without this boundary.
 */
function assembleWriterPrompt(
    host: Pick<MemoryHost, "parseChatML">,
    frame: string,
    slots: AnalysisSlots | PatchSlots,
    boundarySlot: "language" | "rules",
    slotPrefix = slots[boundarySlot],
): FilledPrompt {
    const messages = host.parseChatML(frame)!;
    const prompt = fillSlots(messages, slots);
    const first = messages[0];
    const token = `{{slot::${boundarySlot}}}`;
    const index = first?.content.indexOf(token) ?? -1;
    if (first?.role !== "system" || index === -1) return prompt;
    const prefix = fillSlots([{ ...first, content: first.content.slice(0, index + token.length) }], {
        ...slots,
        [boundarySlot]: slotPrefix,
    }).formated[0].content;
    const system = prompt.formated[0];
    const suffix = system.content.slice(prefix.length);
    return {
        ...prompt,
        formated: [
            { ...system, content: prefix },
            ...(suffix === "" ? [] : [{ ...system, content: suffix }]),
            ...prompt.formated.slice(1),
        ],
        cacheableSystemPrefix: true,
    };
}

/** A preset's own frame, parsed and checked, or why it cannot be a call's prompt. */
export type CustomFrame =
    | {
          ok: true;
          /** The frame as parsed, with its slots still in place. */
          messages: OpenAIChat[];
          /** The call's slots the frame does not quote: a warning, since the model then lacks them. */
          unquoted: string[];
          /** The names the frame quotes that are no slot of the call: they stay literal in the prompt. */
          unknown: string[];
      }
    | { ok: false; error: string };

/**
 * The preset's own frame for `call`, through ChatML and CBS as the default frame goes, with its slots
 * still in place. Blank text, text the parser gives no message for (it needs a leading ChatML marker),
 * and a frame that does not quote every slot of `REQUIRED_SLOT_NAMES[call]` are refused with the reason:
 * a run on one would record nothing it could check. The slots are read from the parsed messages, after
 * CBS, so no CBS branch can hide one.
 */
export function parseCustomFrame(
    host: Pick<MemoryHost, "parseChatML">,
    text: string,
    call: keyof typeof REQUIRED_SLOT_NAMES,
): CustomFrame {
    if (text.trim() === "") {
        return { ok: false, error: `The ${call} prompt is blank` };
    }
    const messages = host.parseChatML(text);
    if (!messages || messages.length === 0) {
        return { ok: false, error: `The ${call} prompt is not ChatML: it holds no <|im_start|> message` };
    }
    const names: readonly string[] = call === "analysis" ? ANALYSIS_SLOT_NAMES : PATCH_SLOT_NAMES;
    const quoted = new Set<string>();
    for (const { content } of messages) {
        for (const match of content.matchAll(SLOT_TOKEN_REGEX)) {
            quoted.add(match[1]);
        }
    }
    const missing = REQUIRED_SLOT_NAMES[call].filter((name) => !quoted.has(name));
    if (missing.length > 0) {
        const list = missing.map((name) => `{{slot::${name}}}`).join(" and ");
        return { ok: false, error: `The ${call} prompt does not quote ${list}` };
    }
    return {
        ok: true,
        messages,
        unquoted: names.filter((name) => !quoted.has(name)),
        unknown: [...quoted].filter((name) => !names.includes(name)),
    };
}

/** Each call's default frame as stored text, with no preset text, and the slot texts the validator reads. */
export function defaultPrompts(): StructuredMemoryDefaultPromptsAnswer {
    return {
        analysis: { frame: analysisFrame(""), format: FORMAT(), rules: RULES },
        patch: { frame: patchFrame(""), format: PATCH_FORMAT, rules: PATCH_RULES },
    };
}

/** The default analysis call, with preset instructions after the leading system block. */
export function assembleAnalysisPrompt(
    host: Pick<MemoryHost, "parseChatML">,
    instructions: string,
    slots: AnalysisSlots,
): FilledPrompt {
    return assembleWriterPrompt(
        host,
        analysisFrame(instructions),
        { ...slots, facts: slots.facts ?? NONE },
        "language",
    );
}

/** The default patch call, with target-varying rule suffixes after the leading system block. */
export function assemblePatchPrompt(
    host: Pick<MemoryHost, "parseChatML">,
    instructions: string,
    slots: PatchSlots,
): FilledPrompt {
    const end = slots.rules.indexOf(PATCH_STABLE_END);
    if (end === -1) return assemblePrompt(host, patchFrame(instructions), slots);
    return assembleWriterPrompt(
        host,
        patchFrame(instructions),
        slots,
        "rules",
        slots.rules.slice(0, end + PATCH_STABLE_END.length),
    );
}

/** The compaction call's messages. */
export function assembleCompactPrompt(
    host: Pick<MemoryHost, "parseChatML">,
    instructions: string,
    slots: CompactSlots,
): FilledPrompt {
    return assemblePrompt(host, compactFrame(instructions), slots);
}

/** The code-owned batch frame is used in both default and fine-tuning modes. */
export function assembleBatchCompactPrompt(
    host: Pick<MemoryHost, "parseChatML">,
    instructions: string,
    slots: BatchCompactSlots,
): FilledPrompt {
    return assemblePrompt(host, batchCompactFrame(instructions), slots);
}

/** The chapter frame always reads the ordered events through slots, including under fine-tuning. */
export function assembleChapterPrompt(
    host: Pick<MemoryHost, "parseChatML">,
    instructions: string,
    slots: ReturnType<typeof chapterSlots>,
): FilledPrompt {
    const frame = `<|im_start|>system<|im_sep|>Write a chapter synopsis of these events in story order. Say only what the events say. Keep the names and dates they give. Avoid wording relative to the day someone reads the synopsis.

Answer with one JSON object, { "title": "...", "synopsis": "..." }. Use at most ${LIMITS.eventTitleChars} characters for the title and ${LIMITS.chapterSynopsisChars} for the synopsis.
Write both in this language: {{slot::language}}${addedInstructions(instructions)}<|im_end|>
<|im_start|>user<|im_sep|>Events:
{{slot::events}}<|im_end|>`;
    return assemblePrompt(host, frame, slots);
}

/** Reviews unresolved threads against the recorded events. Each verdict is a suggestion for the reader. */
export function assembleThreadReviewPrompt(
    host: Pick<MemoryHost, "parseChatML">,
    instructions: string,
    slots: ReturnType<typeof threadReviewSlots>,
): FilledPrompt {
    const frame = `<|im_start|>system<|im_sep|>Review each listed thread using the recorded events. Choose "done" if the thread was resolved, "cancelled" if it became moot, or "keep" if it is still open or the evidence is unclear.
Answer with one JSON object, { "reviews": [{ "threadId": "...", "verdict": "done" | "cancelled" | "keep", "reason": "..." }] }. Use the listed thread ids. Write each reason in at most ${LIMITS.threadReviewReasonChars} characters in this language: {{slot::language}}${addedInstructions(instructions)}<|im_end|>
<|im_start|>user<|im_sep|>Threads:
{{slot::threads}}

Recent events in story order:
{{slot::events}}<|im_end|>`;
    return assemblePrompt(host, frame, slots);
}
