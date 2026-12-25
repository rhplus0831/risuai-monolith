import isEqual from "lodash/isEqual";
import { itemIds } from "../../../shared/recordPatch.ts";
import { type MediaAnswers, normalizeMediaAnswers } from "../../../shared/remoteMedia.ts";
import { parseRevisionToken } from "../../../shared/resources.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import type { CollectionKind, SectionKind } from "../../../shared/sections.ts";

/**
 * Pure three-way record merge policy; no mirror is changed here. A unit is a whole field value,
 * a declared coupled tuple (`SECTION_MERGE_GROUPS`, `CHARACTER_MERGE_GROUPS`), or a whole id-addressed
 * item (`COLLECTION_MERGE_POLICIES`). Objects/arrays inside a field stay atomic. An installed plugin is
 * addressed by name and merges by field and argument (`mergePlugin`). One changed side
 * wins, equal unit values converge, and differing concurrent values conflict. Absence differs from `null`.
 * Required lists cannot merge to empty: no client default is manufactured. The adapter in
 * `src/ts/storage/resourceSync.svelte.ts` validates and detaches the complete result before applying
 * it, and owns `llmSecrets` siblings, `statics` counts and `pluginStorage`'s dictionary merge separately.
 */

export const ABSENT = Symbol("absent");
/** Units of `mergeRecordDraft` that are no field or item id: a list's order, and a list entry as its JSON. */
export const ORDER_UNIT = "\u0000order";
export const ENTRY_UNIT = "\u0000entry";
export const CONFLICT = Symbol("conflict");
type Fields = Record<string, unknown>;
type Groups = readonly (readonly string[])[];
/**
 * What an applied recovery draft does where a merge would conflict: `ours` wins, and this hears which
 * fields or item ids it takes over (or `ORDER_UNIT`). Without it a conflict ends the merge.
 */
type Overrule = (units: readonly string[]) => void;
/**
 * What a write whose answer was lost held, or the unit of it being merged. A unit the server holds exactly as sent
 * is this client's own work, so what stands here since is newer. Everywhere else the saved copy stays the base,
 * for the write may never have landed: a value set back to the saved one then gives way to another writer's,
 * which `replaced` hears. So does a value left as sent, which may never have been saved anywhere (`unsaved`).
 * An applied recovery draft has no `replaced`: it asks about the latter.
 */
export type LostWrite = { sent: unknown; replaced?: (unsaved?: boolean) => void };

/** Selector/configuration tuples are atomic; every unlisted field is an independent unit. */
const SECTION_MERGE_GROUPS = {
    providers: [
        ["additionalParams", "applyAdditionalParamsToAll"],
        ["autoContinueChat", "autoContinueMinTokens"],
    ],
    secrets: [],
    llmSecrets: [],
    ui: [
        ["colorScheme", "colorSchemeName", "customColorScheme"],
        ["textTheme", "customTextTheme"],
        ["font", "customFont"],
        ["customQuotes", "customQuotesData"],
        ["useAutoSuggestions", "autoSuggestClean"],
    ],
    memoryTranslateMedia: [],
} as const satisfies Record<SectionKind, Groups>;

/** Parallel arrays, permission/configuration pairs, and authoring selectors stay together. */
const CHARACTER_MERGE_GROUPS: Groups = [
    ["characters", "characterTalks", "characterActive"],
    ["supaMemory", "supaMemoryOnCount"],
    ["viewScreen", "inlayViewScreen", "newGenData"],
    ["lowLevelAccess", "triggerscript"],
    [
        "ttsMode",
        "ttsSpeech",
        "voicevoxConfig",
        "naittsConfig",
        "gptSoVitsConfig",
        "fishSpeechConfig",
        "oaiVoice",
        "oaiTTSConfig",
        "hfTTS",
        "vits",
    ],
    ["alternateGreetings", "firstMsgIndex"],
];

/** Id shape alone does not grant item independence; required collections cannot merge to empty. */
const COLLECTION_MERGE_POLICIES = {
    presets: "nonemptyItems",
    modules: "items",
    personas: "nonemptyItems",
    credentials: "items",
    modelPresets: "nonemptyItems",
    modelProfiles: "nonemptyItems",
    togglePresets: "items",
    customModels: "items",
    moduleFolders: "items",
    personaFolders: "items",
    presetFolders: "items",
    modelPresetFolders: "items",
    pluginFolders: "items",
    inputHooks: "whole",
    translatorPresets: "selectedItems",
    hypaV3Presets: "selectedItems",
    loreBook: "whole",
    plugins: "plugins",
    hotkeys: "whole",
    authRefreshes: "whole",
    characterOrder: "whole",
    globalscript: "whole",
    globalChatVariables: "whole",
    enabledModules: "whole",
    pluginStorage: "dictionary",
    statics: "counts",
} as const satisfies Record<CollectionKind | "presets" | "modules" | "plugins" | "pluginStorage", string>;

/** An absent own field differs from null, including for names inherited from Object.prototype. */
export function fieldOf(record: Fields, field: string): unknown {
    return Object.hasOwn(record, field) ? record[field] : ABSENT;
}

/**
 * The lost write `text`, unless the server's record cannot hold it: a write applies only to the base it was sent on
 * (null: no record), so it is the first one after that, and a record one write on is either it, as the server
 * keeps it, or another writer's.
 */
export function lostWrite(
    { text, baseRevision }: { text: string; baseRevision: string | null },
    record: { revision: string | null; data: unknown },
    replaced?: () => void,
): LostWrite | undefined {
    const [base, held] = [parseRevisionToken(baseRevision), parseRevisionToken(record.revision)];
    const sent: unknown = JSON.parse(text);
    const writes = held ? held.revision - (base?.seq === held.seq ? base.revision : 0) : 0;
    if (writes !== 1) return { sent, replaced };
    return keptAs(sent, record.data) ? { sent: record.data, replaced } : undefined;
}

/** Whether `held` is `sent` as the server keeps it, with a default in place of a `null` (an emptied number box). */
function keptAs(sent: unknown, held: unknown): boolean {
    if (sent === null || isEqual(sent, held)) return true;
    if (Array.isArray(sent)) {
        return Array.isArray(held) && sent.length === held.length && sent.every((item, at) => keptAs(item, held[at]));
    }
    return (
        isPlainObject(sent) &&
        isPlainObject(held) &&
        [...new Set([...Object.keys(sent), ...Object.keys(held)])].every((key) =>
            keptAs(fieldOf(sent, key), fieldOf(held, key)),
        )
    );
}

/** The unit of a lost write that `take` reads from its record. */
export function lostUnit(lost: LostWrite | undefined, take: (sent: Fields) => unknown): LostWrite | undefined {
    return lost && isPlainObject(lost.sent) ? { ...lost, sent: take(lost.sent) } : undefined;
}

/** Unchanged or equal changes converge; different concurrent changes of one unit conflict. */
export function mergeUnit(base: unknown, theirs: unknown, ours: unknown, lost?: LostWrite): unknown {
    if (isEqual(theirs, base) || isEqual(theirs, ours) || (lost && isEqual(theirs, lost.sent))) return ours;
    const asSaved = isEqual(ours, base);
    const asSent = lost !== undefined && isEqual(ours, lost.sent);
    // A value left as sent was replaced by a later write or never landed: nothing typed here since is lost with it.
    if (!asSaved && !(asSent && lost.replaced)) return CONFLICT;
    if (asSaved !== asSent) lost?.replaced?.(asSent);
    return theirs;
}

/** Merges whole field values and declared tuples, preserving every present key as an own key. */
function mergeFields(
    base: Fields,
    theirs: Fields,
    ours: Fields,
    groups: Groups,
    mergeField: (field: string, base: unknown, theirs: unknown, ours: unknown, lost?: LostWrite) => unknown = (
        _field,
        ...unit
    ) => mergeUnit(...unit),
    excluded: readonly string[] = [],
    overrule?: Overrule,
    lost?: LostWrite,
): Fields | null {
    const entries = new Map<string, unknown>();
    const grouped = new Set([...groups.flat(), ...excluded]);
    for (const group of groups) {
        const tuple = (record: Fields) => group.map((field) => fieldOf(record, field));
        let merged = mergeUnit(tuple(base), tuple(theirs), tuple(ours), lostUnit(lost, tuple));
        if (merged === CONFLICT) {
            if (!overrule) return null;
            overrule(group.filter((field) => !isEqual(fieldOf(theirs, field), fieldOf(ours, field))));
            merged = tuple(ours);
        }
        group.forEach((field, index) => entries.set(field, (merged as unknown[])[index]));
    }
    for (const field of new Set([...Object.keys(base), ...Object.keys(theirs), ...Object.keys(ours)])) {
        if (grouped.has(field)) continue;
        const read = (record: Fields) => fieldOf(record, field);
        let value = mergeField(field, read(base), read(theirs), read(ours), lostUnit(lost, read));
        if (value === CONFLICT) {
            if (!overrule) return null;
            overrule([field]);
            value = fieldOf(ours, field);
        }
        entries.set(field, value);
    }
    return Object.fromEntries([...entries].filter(([, value]) => value !== ABSENT));
}

/** Sections merge unknown fields too; llmSecrets uses its separate sibling-body contract. */
export function mergeSectionFields(
    kind: SectionKind,
    base: unknown,
    theirs: unknown,
    ours: unknown,
    overrule?: Overrule,
    lost?: LostWrite,
): Fields | null {
    if (!isPlainObject(base) || !isPlainObject(theirs) || !isPlainObject(ours)) return null;
    return mergeFields(base, theirs, ours, SECTION_MERGE_GROUPS[kind], undefined, undefined, overrule, lost);
}

/**
 * Answers about servers (`shared/remoteMedia.ts`) merge by server. One that got a yes and a no is refused: a wrong no
 * costs a question, a wrong yes cannot be called back.
 */
function mergeMediaAnswers(...sides: [unknown, unknown, unknown]): MediaAnswers {
    const [base, theirs, ours] = sides.map((side) => {
        const { allowed, refused, quiet } = normalizeMediaAnswers(side);
        const of = (server: string) => (refused.includes(server) ? "no" : allowed.includes(server) ? "yes" : undefined);
        return { servers: [...allowed, ...refused], of, quiet };
    });
    const pick = <T>(b: T, t: T, o: T, both: T) => (o === b ? t : t === b || t === o ? o : both);
    const merged: MediaAnswers = { allowed: [], refused: [] };
    for (const server of new Set([...theirs.servers, ...ours.servers])) {
        const answer = pick(base.of(server), theirs.of(server), ours.of(server), "no");
        if (answer) merged[answer === "yes" ? "allowed" : "refused"].push(server);
    }
    const quiet = pick(base.quiet, theirs.quiet, ours.quiet, true);
    return normalizeMediaAnswers({ ...merged, ...(quiet === undefined ? {} : { quiet }) });
}

/** Fixed identity/kind fields must agree; other fields use the ordinary three-way merge. */
function mergeCharacterField(field: string, base: unknown, theirs: unknown, ours: unknown, lost?: LostWrite): unknown {
    if (field === "chaId" || field === "type") return isEqual(theirs, ours) ? ours : CONFLICT;
    if (field === "remoteMedia") {
        const whole = mergeUnit(base, theirs, ours, lost);
        return whole === CONFLICT ? mergeMediaAnswers(base, theirs, ours) : whole;
    }
    return mergeUnit(base, theirs, ours, lost);
}

/** Stored character fields merge atomically by tuple or field. */
export function mergeCharacterFields(
    base: Fields,
    theirs: Fields,
    ours: Fields,
    overrule?: Overrule,
    lost?: LostWrite,
): Fields | null {
    return mergeFields(base, theirs, ours, CHARACTER_MERGE_GROUPS, mergeCharacterField, undefined, overrule, lost);
}

/** Only explicitly id-addressed kinds and the installed plugins participate in item merging. */
export function isItemMergeKind(kind: string): kind is keyof typeof COLLECTION_MERGE_POLICIES {
    if (!Object.hasOwn(COLLECTION_MERGE_POLICIES, kind)) return false;
    const policy = COLLECTION_MERGE_POLICIES[kind as keyof typeof COLLECTION_MERGE_POLICIES];
    return policy === "items" || policy === "nonemptyItems" || policy === "selectedItems" || policy === "plugins";
}

/** An installed plugin merges by field and its settings by argument: they are typed one at a time. */
function mergePlugin(base: unknown, theirs: unknown, ours: unknown, lost?: LostWrite): unknown {
    const byField = (
        b: unknown,
        t: unknown,
        o: unknown,
        unit?: LostWrite,
        mergeField?: Parameters<typeof mergeFields>[4],
    ) =>
        isPlainObject(b) && isPlainObject(t) && isPlainObject(o)
            ? (mergeFields(b, t, o, [], mergeField, undefined, undefined, unit) ?? CONFLICT)
            : mergeUnit(b, t, o, unit);
    return byField(base, theirs, ours, lost, (field, ...unit) => (field === "realArg" ? byField : mergeUnit)(...unit));
}

/**
 * Every input must pass `itemIds`; normalizers alone do not grant item independence. Concurrent
 * same-id additions need equal values; an edit against deletion conflicts. Reordering compares
 * surviving base ids: two reorders conflict even when equal, one wins, otherwise server order wins.
 * The order is a unit like any other for a lost write.
 * Start from the winning side's full id order, then append unseen ids from the other side.
 * Unchanged items can accept the other side's deletion.
 */
function mergeItems(
    base: unknown,
    theirs: unknown,
    ours: unknown,
    overrule?: Overrule,
    key: "id" | "name" = "id",
    mergeItem = mergeUnit,
    lost?: LostWrite,
): Fields[] | null {
    const [baseIds, theirIds, ourIds] = [itemIds(base, key), itemIds(theirs, key), itemIds(ours, key)];
    if (!baseIds || !theirIds || !ourIds) return null;
    const sentIds = lost && itemIds(lost.sent, key);
    const byId = (list: unknown, ids: string[]) => new Map(ids.map((id, index) => [id, (list as Fields[])[index]]));
    const [saved, remote, local] = [byId(base, baseIds), byId(theirs, theirIds), byId(ours, ourIds)];
    const sent = sentIds && byId(lost.sent, sentIds);
    const merged = new Map<string, Fields>();
    for (const id of new Set([...baseIds, ...theirIds, ...ourIds])) {
        const [b, t, o] = [saved, remote, local].map((list) => list.get(id) ?? ABSENT);
        let value = mergeItem(b, t, o, sent && { ...lost, sent: sent.get(id) ?? ABSENT });
        if (value === CONFLICT) {
            if (!overrule) return null;
            overrule([id]);
            value = local.get(id) ?? ABSENT;
        }
        if (value !== ABSENT) merged.set(id, value as Fields);
    }
    const reordered = (ids: string[], from: string[]) => {
        const surviving = from.filter((id) => remote.has(id) && local.has(id));
        const survivingSet = new Set(surviving);
        return !isEqual(
            ids.filter((id) => survivingSet.has(id)),
            surviving,
        );
    };
    const order = sentIds && !reordered(theirIds, sentIds) ? sentIds : baseIds;
    const theirReorder = reordered(theirIds, order);
    const ourReorder = reordered(ourIds, order);
    if (theirReorder && ourReorder) {
        if (!overrule) return null;
        overrule([ORDER_UNIT]);
    } else if (theirReorder && sentIds && reordered(ourIds, sentIds)) lost.replaced?.();
    const [first, second] = ourReorder ? [ourIds, theirIds] : [theirIds, ourIds];
    return [...new Set([...first, ...second])].filter((id) => merged.has(id)).map((id) => merged.get(id)!);
}

/** Selectable lists keep a sole surviving local selection change; otherwise remote selection must survive. */
function mergeSelectedItems(
    base: unknown,
    theirs: unknown,
    ours: unknown,
    overrule?: Overrule,
    lost?: LostWrite,
): Fields | null {
    if (!isPlainObject(base) || !isPlainObject(theirs) || !isPlainObject(ours)) return null;
    const read = (field: string) => (record: Fields) => fieldOf(record, field);
    const [baseItems, theirItems, ourItems] = [base, theirs, ours].map(read("items"));
    const lostItems = lostUnit(lost, read("items"));
    const items = mergeItems(baseItems, theirItems, ourItems, overrule, undefined, undefined, lostItems);
    if (!items || items.length === 0) return null;
    const [saved, t, o] = [base, theirs, ours].map(read("selectedId"));
    const lostSelection = lostUnit(lost, read("selectedId"));
    const b = lostSelection && isEqual(t, lostSelection.sent) ? t : saved;
    const exists = (id: unknown) => items.some((item) => item.id === id);
    const preferred = !isEqual(o, b) && isEqual(t, b) && exists(o) ? o : t;
    // An applied draft can remove the item that is selected now.
    const selectedId = [preferred, ...(overrule ? [o, items[0].id] : [])].find(exists);
    if (selectedId === undefined) return null;
    const fields = mergeFields(base, theirs, ours, [], undefined, ["items", "selectedId"], overrule, lost);
    return fields && { ...fields, items, selectedId };
}

/** Item collections allow concurrent creation against an empty base; malformed ids or invalid results conflict. */
export function mergeItemCollection(
    kind: keyof typeof COLLECTION_MERGE_POLICIES,
    base: unknown,
    theirs: unknown,
    ours: unknown,
    overrule?: Overrule,
    lost?: LostWrite,
): Fields[] | Fields | null {
    const policy = COLLECTION_MERGE_POLICIES[kind];
    if (policy === "selectedItems")
        return mergeSelectedItems(base === ABSENT ? { items: [] } : base, theirs, ours, overrule, lost);
    const saved = base === ABSENT ? [] : base;
    if (policy === "plugins") return mergeItems(saved, theirs, ours, overrule, "name", mergePlugin, lost);
    if (policy !== "items" && policy !== "nonemptyItems") return null;
    const items = mergeItems(saved, theirs, ours, overrule, undefined, undefined, lost);
    return items && (items.length > 0 || policy === "items") ? items : null;
}

/** What `current` changed against `base` and a whole replacement by `draft` undoes: fields, entries or the order. */
function replacedUnits(base: unknown, current: unknown, draft: unknown): string[] {
    if (isPlainObject(current) && isPlainObject(draft)) {
        const saved = isPlainObject(base) ? base : {};
        return [...new Set([...Object.keys(current), ...Object.keys(draft)])].filter((field) => {
            const value = fieldOf(current, field);
            return !isEqual(value, fieldOf(draft, field)) && !isEqual(value, fieldOf(saved, field));
        });
    }
    const [before, now, next] = [base, current, draft].map(
        (list) => new Set(Array.isArray(list) ? list.map((entry) => JSON.stringify(entry)) : []),
    );
    const entries = [...new Set([...now, ...next])].filter(
        (entry) => now.has(entry) !== next.has(entry) && now.has(entry) !== before.has(entry),
    );
    if (entries.length > 0) return entries.map((entry) => ENTRY_UNIT + entry);
    const common = (list: Set<string>, other: Set<string>) => [...list].filter((entry) => other.has(entry));
    return isEqual(common(now, next), common(next, now)) ? [] : [ORDER_UNIT];
}

/**
 * A recovery draft applied to the record as it is now (`current`): only what the draft changed against
 * `base`, the saved copy its edit was made on, goes in. Where the current record changed too, the draft wins
 * and `overruled` names the unit, for the question before it. Without a base (ABSENT) nothing counts as
 * removed and every difference is named. What does not merge by units goes in whole. `lost`: the write the
 * draft's text came after.
 */
export function mergeRecordDraft(
    kind: string,
    base: unknown,
    current: unknown,
    draft: unknown,
    lost?: LostWrite,
): { data: unknown; overruled: string[] } {
    const overruled: string[] = [];
    const overrule: Overrule = (units) => overruled.push(...units);
    const fields = base === ABSENT ? {} : base;
    let data: unknown = null;
    if (Object.hasOwn(SECTION_MERGE_GROUPS, kind)) {
        data = mergeSectionFields(kind as SectionKind, fields, current, draft, overrule, lost);
    } else if (isItemMergeKind(kind)) {
        data = mergeItemCollection(kind, base, current, draft, overrule, lost);
    } else if (kind === "characters" && isPlainObject(fields) && isPlainObject(current) && isPlainObject(draft)) {
        data = mergeCharacterFields(fields, current, draft, overrule, lost);
    }
    if (data !== null) return { data, overruled };
    const whole = mergeUnit(base, current, draft, lost);
    return whole === CONFLICT
        ? { data: draft, overruled: replacedUnits(base, current, draft) }
        : { data: whole, overruled: [] };
}
