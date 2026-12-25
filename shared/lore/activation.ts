import { CCardLib } from "@risuai/ccardlib";
import { plainMatchText } from "../cbs/comments.ts";
import type { Chat, Message, character, groupChat, loreBook } from "../database.ts";
import { eligibleHistory } from "../eligibleHistory.ts";
import type { DeepReadonly } from "../readonly.ts";
import { mergeOwnerLore, offOverrideIds } from "./overrides.ts";

/**
 * Runs lore activation for both hosts through `LoreActivationInput` and `LoreHost`; no client
 * stores are imported. `src/ts/process/lorebook.svelte.ts` supplies the tab host and
 * `server/src/lua/bindings.ts` supplies the server host. Child expansion uses local snapshots;
 * chat overrides are resolved by `shared/lore/overrides.ts`. Recursive matching precedes the
 * single budget pass. Token counts must all succeed, and the budget pass must not stop the
 * activation (`LoreActivationInput.stopOverBudget`), before pending activation flags are written;
 * regex failures instead count as no match. Injection edits run after budgeting without recounting.
 */

/**
 * Lorebook activation, shared by the client and the server: the key, regex, and decorator matching
 * over the chat, recursion, the token budget, and `@@inject_lore`. The application state comes
 * through `input` and `host`. The module also uses `Math.random` for `@@probability`.
 */
export type LoreActivationInput = {
    /** The chat's owner character (before chat overrides; group owners are archived and refused). */
    character: DeepReadonly<Pick<character | groupChat, "name" | "globalLore" | "loreSettings">>;
    /** The chat, including its local lore and overrides of the owner's lore. */
    chat: DeepReadonly<Chat>;
    /** The enabled modules' lore for this chat: global, chat, character, the bound persona's. */
    moduleLorebooks: loreBook[];
    /** `memoryTranslateMedia.loreBookDepth`, unless the character sets `loreSettings.scanDepth`. */
    loreBookDepth: number;
    /** `providers.loreBookToken`, unless the character sets `loreSettings.tokenBudget`. */
    loreBookToken: number;
    /** The user's name in the scanned text: the effective persona's (a bound persona wins). */
    userName: string;
    /**
     * Stop instead of dropping: when the budget pass rejects an entry that does not carry
     * `@@ignore_on_max_context`, the activation returns no active, writes no flag, and is `stopped`.
     * Rejected entries that all carry the decorator are dropped as without this option.
     */
    stopOverBudget?: boolean;
};

/**
 * The application state activation reads and writes outside `input`. The client's host is
 * `activatePinnedLore` in `src/ts/process/lorebook.svelte.ts` (the regex test runs in the tab); the
 * server's is `activateJobLore` in `server/src/lua/bindings.ts`, whose regex test is a script worker
 * task (`server/src/scripts/worker.ts`) and so asynchronous.
 */
export type LoreHost = {
    /** A group member's name by `chaId`, for a message without a `name`. */
    findCharacterName: (id: string) => string | undefined;
    /** The chat's variables (the keep and don't-activate-after-match flags). */
    getChatVar: (key: string) => string;
    setChatVar: (key: string, value: string) => void;
    pickHashRand: (cid: number, word: string) => number;
    /** CBS over an entry's content for its token count (no side effects). */
    parseCBS: (text: string) => string;
    tokenize: (text: string) => Promise<number>;
    /** A regex key's test; it throws (or rejects) for an invalid pattern, which matches nothing. */
    testRegex: (pattern: string, flags: string, text: string) => boolean | Promise<boolean>;
    /**
     * Lets other work run, awaited each time the activation has held the thread for `LORE_TURN_MS`. A rejection ends
     * the activation. Only the server has it, where a lorebook made to take long would stop every device.
     */
    yieldTurn?: () => Promise<void>;
};

const LORE_TURN_MS = 50;

/**
 * The most steps of one activation: the entries examined in all rounds, and the matches logged. That is 100 rounds over
 * 20,000 waiting entries, where a real lorebook needs a few rounds. Entries made to activate each other one at a time
 * take half the square of their number.
 */
const MAX_LORE_STEPS = 2_000_000;

/**
 * An entry activation examined (it reached the decorator parse), whether or not it activated: its
 * activation fields as stored, and the text activation made of it.
 */
export type LoreScanned = Pick<
    loreBook,
    | "id"
    | "mode"
    | "key"
    | "secondkey"
    | "selective"
    | "useRegex"
    | "alwaysActive"
    | "comment"
    | "content"
    | "insertorder"
> & {
    /**
     * The content without its decorators, as activation used it. For a `child` entry that stood in for
     * its linked entry, the linked entry's (the fields above stay the child's own).
     */
    text: string;
    /** The lore list that holds the entry; for a `child` entry, the one that holds its linked entry. */
    list: "character" | "chat" | "module";
};

/** One `@@inject_lore` edit that modified a target `LoreActive`'s prompt. */
export type LoreInjectedSource = {
    /** The index in `LoreActivation.scanned` of the injector entry. */
    entry: number;
    /** Whether the injector's own rules allow keeping its text while it is off (`LoreActive.cacheable`). */
    cacheable: boolean;
    /** The injector's `LoreActive.tokens` (the lore budget's unit). */
    tokens: number;
    operation: "append" | "prepend" | "replace";
    param: string;
};

/** An activated lore prompt with placement, budget cost, ordering, and optional injection instructions. */
export type LoreActive = {
    /** The index in `LoreActivation.scanned` of the entry this prompt came from. */
    entry: number;
    /**
     * `@@inject_lore` entries that edited `prompt` on this activation, in the order they ran. Absent
     * when none edited it.
     */
    injected?: LoreInjectedSource[];
    /**
     * The entry is active whatever the chat says: it is always active (a `child` standing in for its
     * linked entry counts) or carries `@@activate`. An entry that `@@keep_activate_after_match` keeps
     * active is not constant, since a key match turned it on.
     */
    constant: boolean;
    /**
     * Keeping the entry's text in the prompt while the entry is off would not contradict its author.
     * False for a `child` entry, for an entry with `@@probability`, `@@activate_only_after`,
     * `@@activate_only_every` or `@@dont_activate_after_match`, and for one with `@@exclude_keys` or
     * `@@exclude_keys_all` unless it is `constant` (a constant entry skips the key search, so its excluded
     * keys are never looked for).
     */
    cacheable: boolean;
    depth: number;
    pos: string;
    prompt: string;
    role: "system" | "user" | "assistant";
    order: number;
    tokens: number;
    priority: number;
    source: string;
    inject: {
        operation: "append" | "prepend" | "replace";
        location: string;
        param: string;
        lore: boolean;
    } | null;
};

/** One successful key match and the scanned text and source that caused it. */
export type LoreMatch = { prompt: string; source: string; activated: string };

/** An entry the budget pass dropped: its trimmed comment, else its trimmed key, else `lorebook <index>`. */
export type LoreRejected = { name: string; tokens: number };

/**
 * The token budget pass: `used` is the kept entries' total before `@@inject_lore` edits (accepted
 * injectors included), `limit` the budget, and the rejected entries are the ones the pass dropped,
 * listed in the order it tried them (priority descending).
 *
 * The pass runs once, after every recursion round: an entry it rejects has still activated what its
 * content matched, and its keep and don't-activate-after-match flags are still written, unless the
 * activation is `stopped`, which writes no entry's flag. Every rejected entry is counted and named,
 * one with `@@ignore_on_max_context` included.
 */
export type LoreBudget = {
    used: number;
    limit: number;
    rejectedCount: number;
    rejectedTokens: number;
    rejected: LoreRejected[];
};

/**
 * Activation output: emitted lore, matching diagnostics, and the pre-injection budget result.
 *
 * `stopped` is present only when `LoreActivationInput.stopOverBudget` was set and the budget pass
 * rejected an entry without `@@ignore_on_max_context`: `actives` is then empty, `budget` is the
 * pass's result as it would have been, and no keep or don't-activate-after-match flag was written.
 *
 * `scanned` lists every entry that reached the decorator parse, once each, in the order activation
 * first examined it. `skipped` lists the ones it passed over before the parse, and is absent without
 * one: an entry with an empty key that is not always active, an editor folder marker, and a child link
 * to an entry the chat turns off or to one that is gone. Nothing activates them, but `{{lorebook}}`
 * shows them.
 */
export type LoreActivation = {
    actives: LoreActive[];
    matchLog: LoreMatch[];
    budget: LoreBudget;
    scanned: LoreScanned[];
    skipped?: Omit<LoreScanned, "text">[];
    stopped?: true;
};

/**
 * Runs `steps` synchronously while every yielded value is a boolean; at the first promise it
 * continues asynchronously (a rejection is thrown into the generator).
 */
function runSteps(
    steps: Generator<boolean | Promise<boolean>, boolean, boolean>,
    next: { value: boolean } | { error: unknown } = { value: false },
): boolean | Promise<boolean> {
    let step = "error" in next ? steps.throw(next.error) : steps.next(next.value);
    while (!step.done) {
        const value = step.value;
        if (typeof value !== "boolean") {
            return Promise.resolve(value).then(
                (resolved) => runSteps(steps, { value: resolved }),
                (error: unknown) => runSteps(steps, { error }),
            );
        }
        step = steps.next(value);
    }
    return step.value;
}

function loreEntryName(entry: loreBook, index: number): string {
    const comment = typeof entry.comment === "string" ? entry.comment.trim() : "";
    const key = typeof entry.key === "string" ? entry.key.trim() : "";
    return comment || key || `lorebook ${index}`;
}

/** An activated entry's text, which later rounds scan. */
type LoreRecursivePrompt = { prompt: string; source: string; data: string };

/** What `searchMatch` reads of the search it serves. */
export type LoreSearchScope = {
    host: Pick<LoreHost, "findCharacterName" | "testRegex">;
    userName: string;
    /** The speaker of a message with neither a `name` nor a group member behind it. */
    charName: string;
    /** What activated entries added to the scan, as it stands at this search. */
    recursivePrompt: readonly LoreRecursivePrompt[];
    /** Takes every match. */
    matchLog: LoreMatch[];
};

type ScanMessages = readonly DeepReadonly<Pick<Message, "role" | "data" | "name" | "saying">>[];
type SearchOptions = {
    keys: string[];
    searchDepth: number;
    regex?: boolean;
    fullWordMatching: boolean;
    all?: boolean;
    dontSearchWhenRecursive: boolean;
};

type ScanRow = {
    source: string;
    speaker?: string;
    prompt: string;
    data: string;
    plainPrompt?: string;
    plainData?: string;
    words?: Set<string>;
    compact?: string;
    /** A failed test ends its query. A regular miss permits testing the next key. */
    regex?: Map<string, boolean | null>;
};

/**
 * How far a search has read. Each round of the recursion asks it again for every entry still waiting, and only the rows
 * added since can change its answer.
 */
type SearchProgress = {
    /** The first row to read: one added since, or the row that ended the search and ends it again. */
    next: number;
    /** What an `all` search found in the rows before `next`. Any other search found nothing there. */
    allMatched: boolean;
    matches: LoreMatch[];
};

/**
 * Whether `arg.keys` match the last `searchDepth` of `messages` and, unless `dontSearchWhenRecursive`,
 * `recursivePrompt`. A plain key matches lower-cased text without `{{//...}}` and `{{comment:...}}`,
 * including multiline comments, as a whole word under `fullWordMatching`, else as a substring with
 * spaces removed from both sides.
 *
 * Not `async`: the answer is a promise only when a regex test gives one, so a caller that awaits just
 * that case does not yield on any other search. A `searchDepth` at or over the list's length searches
 * every row.
 */
export function searchMatch(
    messages: ScanMessages,
    arg: SearchOptions,
    scope: LoreSearchScope,
): boolean | Promise<boolean> {
    return searchRows([], messages, arg, scope);
}

function searchRows(
    rows: ScanRow[],
    messages: ScanMessages,
    arg: SearchOptions,
    { host, userName, charName, recursivePrompt, matchLog }: LoreSearchScope,
    searches = new Map<string, SearchProgress>(),
    turnIfDue?: () => Promise<void> | undefined,
): boolean | Promise<boolean> {
    // Keep the bounds of slice(max(0, length - depth)), including invalid @@scan_depth values.
    const messageCount = messages.length;
    const start = Math.min(messageCount, Math.max(0, Math.trunc(messageCount - arg.searchDepth) || 0));
    const end = messageCount + (arg.dontSearchWhenRecursive ? 0 : recursivePrompt.length);

    // Snapshot this query before any worker await. A later query can see edited messages. Keep
    // stable indices across depths and append recursive rows only as entries activate.
    for (let i = start; i < messageCount; i++) {
        const msg = messages[i];
        const source = msg.role === "user" ? "user" : "char";
        const speaker =
            source === "user"
                ? userName
                : (msg.name ?? (msg.saying ? host.findCharacterName(msg.saying) : null) ?? charName);
        const row = rows[i];
        if (!row || row.data !== msg.data || row.source !== source || row.speaker !== speaker) {
            rows[i] = { source, speaker, prompt: `\x01{{${speaker}}}:${msg.data}\x01`, data: msg.data };
            // A search may have read the message before it was edited.
            if (row) searches.clear();
        }
    }
    for (let i = Math.max(rows.length, messageCount); i < end; i++) {
        rows[i] = { ...recursivePrompt[i - messageCount] };
    }

    const query = JSON.stringify([start, arg]);
    const search = searches.get(query) ?? { next: start, allMatched: arg.all ?? false, matches: [] };
    searches.set(query, search);
    // Every round logs all matches of a search, those of earlier rounds too.
    for (const match of search.matches) matchLog.push(match);

    function log(activated: string, prompt: string): LoreMatch {
        const index = search.next;
        const row = rows[index];
        const source = index < messageCount ? `message ${index - start} by ${row.source}` : "lorebook " + row.source;
        const match = { source, prompt, activated };
        matchLog.push(match);
        return match;
    }

    const keys = arg.keys.map((key) => key.trim()).filter(Boolean);
    if (arg.regex) {
        // A generator, so the search stays synchronous while `testRegex` answers synchronously
        // (the client) and suspends only on a promise (the server's worker).
        return runSteps(
            (function* (): Generator<boolean | Promise<boolean>, boolean, boolean> {
                for (; search.next < end; search.next++) {
                    const row = rows[search.next];
                    for (const regexString of keys) {
                        let matched = row.regex?.get(regexString);
                        if (matched === undefined) {
                            // The last slash closes /pattern/flags. A malformed key ends this query.
                            const lastSlash = regexString.lastIndexOf("/");
                            if (!regexString.startsWith("/") || lastSlash <= 0) {
                                return false;
                            }
                            const pattern = regexString.substring(1, lastSlash);
                            const flags = regexString.substring(lastSlash + 1);
                            try {
                                matched = yield host.testRegex(pattern, flags, row.data);
                            } catch {
                                matched = null;
                            }
                            (row.regex ??= new Map()).set(regexString, matched);
                        }
                        if (matched === null) {
                            return false;
                        }
                        if (matched) {
                            log(regexString, row.prompt);
                            return true;
                        }
                    }
                }
                return false;
            })(),
        );
    }

    const needles = keys.map((key) => {
        const lower = key.toLocaleLowerCase();
        return arg.fullWordMatching ? lower : lower.replace(/ /g, "");
    });
    let k = 0;
    function read(): boolean | Promise<boolean> {
        while (search.next < end) {
            const row = rows[search.next];
            const data = (row.plainData ??= plainMatchText(row.data));
            const haystack = arg.fullWordMatching
                ? (row.words ??= new Set(data.split(" ")))
                : (row.compact ??= data.replace(/ /g, ""));
            for (; k < keys.length; k++) {
                const matched = typeof haystack === "string" ? haystack.includes(needles[k]) : haystack.has(needles[k]);
                if (matched) {
                    row.plainPrompt ??= row.prompt === row.data ? data : plainMatchText(row.prompt);
                    if (!arg.all) {
                        log(keys[k], row.plainPrompt);
                        return true;
                    }
                    // One long key list can fill the log by itself.
                    if (matchLog.length < MAX_LORE_STEPS) {
                        search.matches.push(log(keys[k], row.plainPrompt));
                    }
                } else {
                    search.allMatched = false;
                }
                // A long key list takes seconds on one long text. After the key, so that every turn gets further.
                const turn = k % 32 === 31 ? turnIfDue?.() : undefined;
                if (turn) {
                    k++;
                    return turn.then(read);
                }
            }
            k = 0;
            search.next++;
            const turn = turnIfDue?.();
            if (turn) {
                return turn.then(read);
            }
        }
        return search.allMatched;
    }
    return read();
}

/**
 * The lore of `input.chat` that activates, and why: `loadLoreBookV3Prompt` on the client.
 * Applies chat overrides to owner lore, silently drops orphans, and skips child links to an off or missing entry.
 * Searches, in this order (a `child` entry links to an earlier entry with its id), the owner's
 * `globalLore` merged with the chat's overrides (`mergeOwnerLore`), the chat's `localLore`, and the
 * module lore the caller resolved (`input.moduleLorebooks`).
 */
export async function activateLore(input: LoreActivationInput, host: LoreHost): Promise<LoreActivation> {
    const char = input.character;
    const lorechat = input.chat;
    const overrides = lorechat.loreOverrides ?? [];
    const ownerLore = char.globalLore ?? [];
    const characterLore = mergeOwnerLore(ownerLore, overrides).lore;
    const offIds = offOverrideIds(ownerLore, overrides);
    const chatLore = lorechat.localLore ?? [];
    // Snapshot only the primitive fields activation uses. A worker await can span a lore edit,
    // and expanding a child must never write into the original entry.
    const fullLore = [...characterLore, ...chatLore, ...input.moduleLorebooks].map(
        ({ id, mode, key, secondkey, selective, useRegex, alwaysActive, comment, content, insertorder }) => ({
            id,
            mode,
            key,
            secondkey,
            selective,
            useRegex,
            alwaysActive,
            comment,
            content,
            insertorder,
        }),
    );
    const listOf = (index: number): LoreScanned["list"] =>
        index < characterLore.length ? "character" : index < characterLore.length + chatLore.length ? "chat" : "module";
    const currentChat = lorechat.message;
    const scanMessages = eligibleHistory(currentChat).messages;
    const scanRows: ScanRow[] = [];
    const searches = new Map<string, SearchProgress>();
    const loreDepth = char.loreSettings?.scanDepth ?? input.loreBookDepth;
    const loreToken = char.loreSettings?.tokenBudget ?? input.loreBookToken;
    const fullWordMatchingSetting = char.loreSettings?.fullWordMatching ?? false;
    const chatLength = currentChat.length + 1; //includes first message
    const recursiveScanning = char.loreSettings?.recursiveScanning ?? true;
    const recursivePrompt: LoreRecursivePrompt[] = [];
    const matchLog: LoreMatch[] = [];

    // The entry a child link names is the first with its id. Every round asks for each link not yet active.
    const linkTargets = new Map<string | undefined, number>();
    fullLore.forEach(({ mode, id }, i) => {
        if (mode !== "child" && !linkTargets.has(id)) linkTargets.set(id, i);
    });

    let matching = true;
    let actives: LoreActive[] = [];
    const scanned: LoreScanned[] = [];
    /** Each examined entry's index in `scanned`, by its index in `fullLore`. */
    const scannedIndexes = new Map<number, number>();
    const pendingCounts: { active: LoreActive; count: Promise<number> }[] = [];
    const activeNames = new Map<LoreActive, string>();
    // The actives whose entry carries `@@ignore_on_max_context`. Their priority does not say so: a
    // later `@@priority` replaces the decorator's, and the same value can come from elsewhere.
    const droppableActives = new Set<LoreActive>();
    const pendingFlags = new Map<string, string>();
    const activatedIndexes = new Set<number>();
    let disabledUIPrompts: string[] = [];
    let steps = 0;
    let turnDueAt = performance.now() + LORE_TURN_MS;
    // Nothing is awaited until a turn is due, so that no change gets in between the searches of an ordinary lorebook.
    const turnIfDue = () => {
        if (!host.yieldTurn || performance.now() < turnDueAt) {
            return undefined;
        }
        return host.yieldTurn().then(() => {
            turnDueAt = performance.now() + LORE_TURN_MS;
        });
    };
    while (matching) {
        matching = false;
        for (let i = 0; i < fullLore.length; i++) {
            if (activatedIndexes.has(i)) {
                continue;
            }
            // A child link to an entry this chat turns off never activates, even when another entry
            // shares its id or the child's content has `@@activate`.
            if (fullLore[i].mode === "child" && offIds.has(fullLore[i].id ?? "")) {
                continue;
            }
            // Nor does a link whose entry is gone, as after deleting it with another chat open. Examined, it
            // would read as merely off, though its text was the deleted entry's.
            const linked = fullLore[i].mode === "child" ? (linkTargets.get(fullLore[i].id) ?? Infinity) : i;
            if (linked > i) {
                continue;
            }
            const entry = fullLore[i];
            // Editor folder keys organize entries. Keep their indexes for child links and diagnostics.
            if (
                !entry.alwaysActive &&
                (!entry.key ||
                    (entry.mode === "folder" && entry.content === "" && entry.key.startsWith("\uf000folder:")))
            ) {
                continue;
            }
            const turn = turnIfDue();
            if (turn) {
                await turn;
            }
            if (++steps + matchLog.length > MAX_LORE_STEPS) {
                console.warn(
                    `[Lore] Stopped looking for more entries after ${MAX_LORE_STEPS} steps, with ${actives.length} active. Only a lorebook made to take long needs that many.`,
                );
                matching = false;
                break;
            }
            let activated = true;
            let pos = "";
            let inject: {
                operation: "append" | "prepend" | "replace";
                location: string;
                param: string;
                lore: boolean;
            } | null = null;
            let depth = 0;
            let scanDepth = loreDepth;
            let order = fullLore[i].insertorder;
            let priority = fullLore[i].insertorder;
            let forceState: string = "none";
            let role: "system" | "user" | "assistant" = "system";
            let searchQueries: {
                keys: string[];
                negative: boolean;
                all?: boolean;
            }[] = [];
            let fullWordMatching = fullWordMatchingSetting;
            let dontSearchWhenRecursive = false;
            let keepActivateAfterMatch = false;
            let dontActivateAfterMatch = false;
            let ignoreOnMaxContext = false;
            // A child takes its linked entry's name, as the editor shows it.
            let nameIndex = i;
            // A later round examines an entry that has not activated again. Its stored fields are
            // read on the first, before a child link overwrites them in the snapshot.
            let scannedIndex = scannedIndexes.get(i);
            const firstScan = scannedIndex === undefined;
            if (scannedIndex === undefined) {
                scannedIndex = scanned.length;
                scannedIndexes.set(i, scannedIndex);
                scanned.push({ ...fullLore[i], text: "", list: listOf(linked) });
            }
            const isChild = fullLore[i].mode === "child";
            let activateDecorator = false;
            let excludeDecorator = false;
            let uncacheableDecorator = false;

            if (fullLore[i].mode === "child") {
                activated = false;
                for (let j = 0; j < i; j++) {
                    if (fullLore[j].id === fullLore[i].id) {
                        if (!activatedIndexes.has(j)) {
                            fullLore[i].comment = fullLore[j].comment;
                            fullLore[i].content = fullLore[j].content;
                            fullLore[i].alwaysActive = true;
                            order = fullLore[j].insertorder;
                            priority = fullLore[j].insertorder;
                            nameIndex = j;
                            activated = true;
                        }
                        break;
                    }
                }
            }
            let itemRecursive: "global" | true | false = "global";
            const content = CCardLib.decorator.parse(fullLore[i].content, (name, arg) => {
                // Noted by name whatever the argument, since an argument the switch refuses still
                // shows what the author meant the entry to do.
                if (name === "activate") {
                    activateDecorator = true;
                } else if (name === "exclude_keys" || name === "exclude_keys_all") {
                    excludeDecorator = true;
                } else if (
                    name === "probability" ||
                    name === "activate_only_after" ||
                    name === "activate_only_every" ||
                    name === "dont_activate_after_match"
                ) {
                    uncacheableDecorator = true;
                }
                switch (name) {
                    case "end": {
                        pos = "depth";
                        depth = 0;
                        return;
                    }
                    case "activate_only_after": {
                        const int = parseInt(arg[0]);
                        if (Number.isNaN(int)) {
                            return false;
                        }
                        if (chatLength < int) {
                            activated = false;
                        }
                        return;
                    }
                    case "activate_only_every": {
                        const int = parseInt(arg[0]);
                        if (Number.isNaN(int)) {
                            return false;
                        }
                        if (chatLength % int !== 0) {
                            activated = false;
                        }
                        return;
                    }
                    case "keep_activate_after_match": {
                        const key =
                            "__internal_ka_" +
                            (fullLore[i].id ?? host.pickHashRand(5555, fullLore[i].content).toString());
                        const vara = pendingFlags.get(key) ?? host.getChatVar(key);
                        if (vara === "true") {
                            forceState = "activate";
                        } else {
                            keepActivateAfterMatch = true;
                        }
                        return false;
                    }
                    case "dont_activate_after_match": {
                        const key =
                            "__internal_da_" +
                            (fullLore[i].id ?? host.pickHashRand(5555, fullLore[i].content).toString());
                        const vara = pendingFlags.get(key) ?? host.getChatVar(key);
                        if (vara === "true") {
                            forceState = "deactivate";
                        } else {
                            dontActivateAfterMatch = true;
                        }
                        return false;
                    }
                    case "depth":
                    case "reverse_depth": {
                        const int = parseInt(arg[0]);
                        if (Number.isNaN(int)) {
                            return false;
                        }
                        depth = int;
                        pos = name === "depth" ? "depth" : "reverse_depth";
                        return;
                    }
                    case "instruct_depth":
                    case "reverse_instruct_depth":
                    case "instruct_scan_depth": {
                        //the instruct mode does not exists in risu
                        return false;
                    }
                    case "role": {
                        if (arg[0] === "user" || arg[0] === "assistant" || arg[0] === "system") {
                            role = arg[0];
                            return;
                        }
                        return false;
                    }
                    case "scan_depth": {
                        scanDepth = parseInt(arg[0]);
                        return;
                    }
                    case "is_greeting": {
                        const int = parseInt(arg[0]);
                        if (Number.isNaN(int)) {
                            return false;
                        }
                        if ((lorechat.fmIndex ?? -1) + 1 !== int) {
                            activated = false;
                        }
                        return;
                    }
                    case "position": {
                        if (
                            arg[0]?.startsWith("pt_") ||
                            ["after_desc", "before_desc", "personality", "scenario"].includes(arg[0])
                        ) {
                            pos = arg[0];
                            return;
                        }
                        return false;
                    }
                    case "inject_lore": {
                        inject ??= {
                            operation: "append",
                            location: "",
                            param: "",
                            lore: true,
                        };
                        inject.location = arg.join(" ");
                        inject.lore = true;
                        return;
                    }
                    case "inject_at": {
                        inject ??= {
                            operation: "append",
                            location: "",
                            param: "",
                            lore: false,
                        };
                        inject.location = arg.join(" ");
                        inject.lore = false;
                        return;
                    }
                    case "inject_replace": {
                        inject ??= {
                            operation: "replace",
                            location: "",
                            param: "",
                            lore: false,
                        };
                        inject.operation = "replace";
                        inject.param = arg.join(" ");
                        return;
                    }
                    case "inject_prepend": {
                        inject ??= {
                            operation: "prepend",
                            location: "",
                            param: "",
                            lore: false,
                        };
                        inject.operation = "prepend";
                        inject.param = arg.join(" ");
                        return;
                    }
                    case "ignore_on_max_context": {
                        priority = -1000;
                        ignoreOnMaxContext = true;
                        return;
                    }
                    case "additional_keys": {
                        searchQueries.push({
                            keys: arg,
                            negative: false,
                        });
                        return;
                    }
                    case "exclude_keys": {
                        searchQueries.push({
                            keys: arg,
                            negative: true,
                        });
                        return;
                    }
                    case "exclude_keys_all": {
                        searchQueries.push({
                            keys: arg,
                            negative: true,
                            all: true,
                        });
                        return;
                    }
                    case "match_full_word": {
                        fullWordMatching = true;
                        return;
                    }
                    case "match_partial_word": {
                        fullWordMatching = false;
                        return;
                    }
                    case "is_user_icon": {
                        //TODO
                        return false;
                    }
                    case "activate": {
                        forceState = "activate";
                        return;
                    }
                    case "dont_activate": {
                        forceState = "deactivate";
                        return;
                    }
                    case "disable_ui_prompt": {
                        if (["post_history_instructions", "system_prompt"].includes(arg[0])) {
                            disabledUIPrompts.push(arg[0]);
                            return;
                        }
                        return false;
                    }
                    case "probability": {
                        if (Math.random() * 100 > parseInt(arg[0])) {
                            activated = false;
                        }
                        return;
                    }
                    case "priority": {
                        priority = parseInt(arg[0]);
                        return;
                    }
                    //We can already do it with search depth, but its more readable and performant this way
                    case "unrecursive": {
                        itemRecursive = false;
                        return;
                    }
                    case "recursive": {
                        itemRecursive = true;
                        return;
                    }
                    case "no_recursive_search": {
                        dontSearchWhenRecursive = true;
                        return;
                    }
                    default: {
                        return false;
                    }
                }
            });
            if (firstScan) {
                scanned[scannedIndex].text = content;
            }

            if (!activated || forceState !== "none" || fullLore[i].alwaysActive) {
                //if the lore is not activated or force activated, skip the search
            } else {
                searchQueries.push({
                    keys: fullLore[i].key.split(","),
                    negative: false,
                });

                if (fullLore[i].secondkey && fullLore[i].selective) {
                    searchQueries.push({
                        keys: fullLore[i].secondkey.split(","),
                        negative: false,
                    });
                }

                for (const query of searchQueries) {
                    const turn = turnIfDue();
                    if (turn) {
                        await turn;
                    }
                    const searched = searchRows(
                        scanRows,
                        scanMessages,
                        {
                            keys: query.keys,
                            searchDepth: scanDepth,
                            regex: fullLore[i].useRegex,
                            fullWordMatching: fullWordMatching,
                            all: query.all,
                            dontSearchWhenRecursive: dontSearchWhenRecursive,
                        },
                        { host, userName: input.userName, charName: char.name, recursivePrompt, matchLog },
                        searches,
                        turnIfDue,
                    );
                    // Awaited only when a regex test is asynchronous or a turn was due: any other search
                    // does not yield, so nothing can change the chat between two entries' searches.
                    const result = typeof searched === "boolean" ? searched : await searched;
                    if (query.negative) {
                        if (result) {
                            activated = false;
                            break;
                        }
                    } else {
                        if (!result) {
                            activated = false;
                            break;
                        }
                    }
                }
            }

            if (forceState === "activate") {
                activated = true;
            } else if (forceState === "deactivate") {
                activated = false;
            }

            if (activated) {
                const constant = !!fullLore[i].alwaysActive || activateDecorator;
                const active: LoreActive = {
                    entry: scannedIndex,
                    constant,
                    cacheable: !isChild && !uncacheableDecorator && (constant || !excludeDecorator),
                    depth: depth,
                    pos: pos,
                    prompt: content,
                    role: role,
                    order: order,
                    tokens: 0,
                    priority: priority,
                    source: fullLore[i].comment || `lorebook ${i}`,
                    inject: inject ?? null,
                };
                activeNames.set(active, loreEntryName(fullLore[nameIndex], nameIndex));
                if (ignoreOnMaxContext) {
                    droppableActives.add(active);
                }
                // Parse CBS in entry order, with runVar left false as in the output path.
                // Start each count now and await them together before the budget pass, so cutoff
                // uses evaluated text without yielding at each entry's count.
                const count = host.tokenize(host.parseCBS(content));
                // A later regex test can yield or throw before the counts are awaited.
                void count.catch(() => {});
                pendingCounts.push({ active, count });
                actives.push(active);
                activatedIndexes.add(i);

                if (keepActivateAfterMatch) {
                    pendingFlags.set(
                        "__internal_ka_" + (fullLore[i].id ?? host.pickHashRand(5555, fullLore[i].content).toString()),
                        "true",
                    );
                }
                if (dontActivateAfterMatch) {
                    pendingFlags.set(
                        "__internal_da_" + (fullLore[i].id ?? host.pickHashRand(5555, fullLore[i].content).toString()),
                        "true",
                    );
                }

                let recursive = recursiveScanning;
                if (itemRecursive !== "global") {
                    recursive = itemRecursive;
                }

                if (recursive) {
                    matching = true;
                    recursivePrompt.push({
                        prompt: content,
                        data: content,
                        source: fullLore[i].comment || `lorebook ${i}`,
                    });
                }
            }
        }
    }

    const counts = await Promise.all(pendingCounts.map(({ count }) => count));
    pendingCounts.forEach(({ active }, index) => {
        active.tokens = counts[index];
    });

    const activesSorted = actives.sort((a, b) => {
        return b.priority - a.priority;
    });

    let usedTokens = 0;
    let rejectedCount = 0;
    let rejectedTokens = 0;
    const rejected: LoreRejected[] = [];
    // Whether the pass rejected an entry its author did not mark as droppable.
    let rejectedRequired = false;

    const activesFiltered = activesSorted.filter((act) => {
        if (usedTokens + act.tokens <= loreToken) {
            usedTokens += act.tokens;
            return true;
        }
        rejectedCount++;
        rejectedTokens += act.tokens;
        rejected.push({ name: activeNames.get(act) ?? act.source, tokens: act.tokens });
        if (!droppableActives.has(act)) {
            rejectedRequired = true;
        }
        return false;
    });
    const budget: LoreBudget = { used: usedTokens, limit: loreToken, rejectedCount, rejectedTokens, rejected };

    // The stop is decided before any flag is written, so the same activation can run again on the
    // chat as it was: a don't-activate-after-match entry still activates then.
    if (input.stopOverBudget === true && rejectedRequired) {
        return { actives: [], matchLog, budget, scanned, stopped: true };
    }

    let activesResorted = activesFiltered.sort((a, b) => {
        return b.order - a.order;
    });

    const loreinjectionLores = activesResorted.filter((act) => {
        return act?.inject?.lore;
    });

    activesResorted = activesResorted.filter((act) => {
        return !act?.inject?.lore;
    });

    //I know this will make token count wrong, but performance is more important here

    for (const lore of loreinjectionLores) {
        const turn = turnIfDue();
        if (turn) {
            await turn;
        }
        const foundLoreIndex = activesResorted.findIndex((l) => {
            return l.source === lore.inject!.location;
        });
        if (foundLoreIndex !== -1) {
            const foundLore = activesResorted[foundLoreIndex];
            const { operation, param } = lore.inject!;
            let applied = true;
            switch (operation) {
                case "append": {
                    foundLore.prompt += " " + lore.prompt;
                    break;
                }
                case "prepend": {
                    foundLore.prompt = lore.prompt + " " + foundLore.prompt;
                    break;
                }
                case "replace": {
                    applied = foundLore.prompt.includes(param);
                    foundLore.prompt = foundLore.prompt.replace(param, () => lore.prompt);
                    break;
                }
            }
            if (applied) {
                (foundLore.injected ??= []).push({
                    entry: lore.entry,
                    cacheable: lore.cacheable,
                    tokens: lore.tokens,
                    operation,
                    param,
                });
            }
        }
    }

    // Writes wait for the counts, the budget pass and the injections (which take turns) so an aborted,
    // failed, or stopped activation leaves no flag. Decorator reads use pendingFlags during the
    // loop so entries sharing a key still see earlier writes.
    for (const [key, value] of pendingFlags) {
        host.setChatVar(key, value);
    }

    const skipped = fullLore.flatMap((entry, i) => (scannedIndexes.has(i) ? [] : [{ ...entry, list: listOf(i) }]));
    return {
        actives: activesResorted.reverse(),
        matchLog: matchLog,
        budget,
        scanned,
        ...(skipped.length > 0 ? { skipped } : {}),
    };
}
