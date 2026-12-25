import { RESOURCE_KIND } from "../../../shared/resources.ts";

/**
 * What may enter the draft journal (`draftJournal.ts`): the one boundary every journal write goes
 * through (a mutation's layers, a recovery draft, an orphan adopted from a closed tab). A record that
 * fails it is not journaled at all, never stripped of a field, so a recovered text is always one the
 * tab would have sent; it is lost with the page as before, and the page-close warning still covers it.
 *
 * Never journaled: the kinds that hold credentials or arbitrary plugin values as such (`llmSecrets`,
 * the `secrets` section, `authRefreshes`, `pluginStorage`, `plugins`), and a `providers` or `customModels` record whose
 * `additionalParams` or `params` name a `header::` line (an `Authorization` header and the like,
 * `server/src/llm/shared.ts`), and the text of an open editor whose field may hold a key or belongs to a provider
 * or a plugin. A secret typed into free text (a prompt, a lore entry, a module's
 * script or URL, a chat message) is journaled like any text, as the server already stores it.
 */

export const JOURNAL_EXCLUDED_KINDS: ReadonlySet<string> = new Set([
    RESOURCE_KIND.llmSecrets,
    RESOURCE_KIND.secrets,
    RESOURCE_KIND.authRefreshes,
    RESOURCE_KIND.pluginStorage,
    RESOURCE_KIND.plugins,
]);

/**
 * What is to be journaled: a record's text (`null` for a delete) by its kind, with what leads back to the
 * saved copy it was made on (`before`), a chat, order, or composer value, or an open editor's text.
 */
export type JournalSubject =
    | { scope: "record"; kind: string; text: string | null; before?: string }
    | { scope: "chat" | "order" | "composer" }
    | { scope: "editor"; mayHoldKey?: boolean };

const HEADER_MARKER = "header::";
/**
 * A JSON `\u` escape can spell part of a header marker. An escaped backslash before a plain
 * `u` (`\\u`) does not require parsing.
 */
function hasUnicodeEscape(text: string): boolean {
    for (let at = text.indexOf("\\u"); at !== -1; at = text.indexOf("\\u", at + 1)) {
        let backslashes = 1;
        while (at - backslashes >= 0 && text[at - backslashes] === "\\") {
            backslashes++;
        }
        if (backslashes % 2 === 1) {
            return true;
        }
    }
    return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `text` parsed, or `undefined` when it is not JSON. */
function parse(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

const mayHold = (text: string, name: string) => text.includes(name) || hasUnicodeEscape(text);

const namesHeader = (key: unknown) => typeof key === "string" && key.includes(HEADER_MARKER);

/** A `providers` section naming a `header::` parameter (`additionalParams`, `[key, value][]`). */
function providersHoldHeader(data: unknown): boolean {
    if (!isPlainObject(data)) {
        return true;
    }
    const params = data.additionalParams;
    return Array.isArray(params) && params.some((pair) => Array.isArray(pair) && namesHeader(pair[0]));
}

/** A `customModels` collection with a model whose `params` lines (`key=value`) name a `header::` key. */
function customModelsHoldHeader(data: unknown): boolean {
    if (!Array.isArray(data)) {
        return true;
    }
    return data.some(
        (model) =>
            isPlainObject(model) &&
            typeof model.params === "string" &&
            model.params.split("\n").some((line) => namesHeader(line.split("=")[0])),
    );
}

/**
 * Whether `subject` may be written to the journal (see the module comment). Only `providers` and
 * `customModels` texts containing `header::` or a Unicode escape require parsing. Invalid JSON
 * fails that check. Character records are eligible without parsing.
 */
export function isJournalEligible(subject: JournalSubject): boolean {
    if (subject.scope === "editor") {
        return !subject.mayHoldKey;
    }
    if (subject.scope !== "record") {
        return true;
    }
    const { kind, text, before } = subject;
    if (JOURNAL_EXCLUDED_KINDS.has(kind)) {
        return false;
    }
    // The saved copy can hold a header the edit removed. No shape is checked here: a patch has another one.
    const holdsHeaders = kind === RESOURCE_KIND.providers || kind === RESOURCE_KIND.customModels;
    if (before !== undefined && holdsHeaders && mayHold(before, HEADER_MARKER)) {
        return false;
    }
    if (text === null) {
        return true;
    }
    switch (kind) {
        case RESOURCE_KIND.providers: {
            if (!mayHold(text, HEADER_MARKER)) {
                return true;
            }
            const data = parse(text);
            return data !== undefined && !providersHoldHeader(data);
        }
        case RESOURCE_KIND.customModels: {
            if (!mayHold(text, HEADER_MARKER)) {
                return true;
            }
            const data = parse(text);
            return data !== undefined && !customModelsHoldHeader(data);
        }
        default:
            return true;
    }
}
