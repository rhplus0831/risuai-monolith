import { isPlainObject } from "./valueKinds.ts";

/** Most servers in each list. The record travels with every change of the character. */
export const MAX_MEDIA_SERVERS = 100;

/**
 * Where a character's content may load pictures, sounds, fonts and other files from, as the person answered.
 * Servers are named as `URL.host` spells them. They are lists because an object would know `constructor`, which is a
 * valid server name, without anyone allowing it.
 */
export type MediaAnswers = {
    allowed: string[];
    refused: string[];
    /** The character no longer asks by itself. */
    quiet?: boolean;
};

/** Each server once, the newest `MAX_MEDIA_SERVERS` of them. */
function serverList(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const servers = new Set<string>(value.filter((server) => typeof server === "string" && server !== ""));
    return [...servers].slice(-MAX_MEDIA_SERVERS);
}

/** `value` itself while it is in order (the save loop compares by identity), else a repaired copy. */
export function normalizeMediaAnswers(value: unknown): MediaAnswers {
    const { quiet, ...given } = isPlainObject(value) ? value : {};
    const refused = serverList(given.refused);
    // Refusing wins: a wrong "no" costs a question, a wrong "yes" cannot be called back.
    const allowed = serverList(given.allowed).filter((server) => !refused.includes(server));
    const same = (list: unknown, servers: string[]) =>
        Array.isArray(list) && list.length === servers.length && servers.every((server, i) => list[i] === server);
    if (same(given.allowed, allowed) && same(given.refused, refused) && ["undefined", "boolean"].includes(typeof quiet))
        return value as MediaAnswers;
    return { ...given, allowed, refused, ...(typeof quiet === "boolean" ? { quiet } : {}) };
}
