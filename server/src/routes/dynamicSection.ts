import type { Hono, MiddlewareHandler } from "hono";
import {
    DYNAMIC_COMPACTION_PATH,
    type DynamicCompactionAnswer,
    type DynamicCompactionBody,
    type DynamicCompactionPreview,
    type DynamicCompactionRefusal,
} from "../../../shared/dynamicCompaction.ts";
import { RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { isValidResourceId, type ResourceStore } from "../data/resourceStore.ts";
import { readJsonBody } from "../http/body.ts";
import type { DynamicSectionStatus, DynamicSectionStore } from "../prompt/dynamicSection.ts";
import { chatSourcesFingerprint, loreSourcesFingerprint } from "../prompt/dynamicSources.ts";
import type { AppEnv } from "../types.ts";
import type { AuthStore } from "./auth.ts";
import { limitedBody } from "./limitedBody.ts";

export { DYNAMIC_COMPACTION_PATH };

/** The body holds two ids, a stamp and a word. */
const MAX_BODY_BYTES = 4 * 1024;

const REFUSAL_TEXT: Record<DynamicCompactionRefusal, string> = {
    none: "No dynamic section is held for the chat",
    stale: "The dynamic section changed since the preview",
    busy: "A job is running in the chat",
    nothingToFree: "A compaction would free nothing",
    noEstimate: "The dynamic section has nothing to estimate from",
    noExpiry: "The last send assumed no cache lifetime",
    sourcesChanged: "The lore sources changed since the last send",
};

/** What a preview reads of the chat's sources besides the section store; `previewOf` turns it into the stamp. */
type Sources = {
    /** The chat row, its Structured Memory records and the lore sources (`chatSourcesFingerprint`). */
    chat: string;
    /** The lore sources alone, compared with the ones the candidate's send started from. */
    lore: string;
};

function sourcesOf(store: ResourceStore, characterId: string, chatId: string): Sources {
    return {
        chat: chatSourcesFingerprint(store, characterId, chatId),
        lore: loreSourcesFingerprint(store, characterId),
    };
}

/**
 * The stamp covers the section store's stamp and the chat's sources, so a preview read before an edit of the
 * chat, its memory records or its lore, a reply, or a restore never confirms after it.
 */
function stampOf(status: DynamicSectionStatus, sources: Sources): string {
    return `${status.stamp}:${sources.chat}`;
}

/** The candidate was built from other lore than there is now, so its figures and text are not current. */
const sourcesChanged = (status: DynamicSectionStatus, sources: Sources) =>
    status.candidate?.sources !== undefined && status.candidate.sources !== sources.lore;

function previewOf(status: DynamicSectionStatus, sources: Sources, busy: boolean) {
    const candidate = status.candidate;
    return {
        held: true,
        busy,
        stamp: stampOf(status, sources),
        committedAt: status.committedAt,
        ...(candidate
            ? {
                  estimate: {
                      sent: candidate.sent,
                      compacted: candidate.compacted,
                      offLoreTokens: candidate.offLoreTokens,
                      cacheTtlMs: candidate.cacheTtlMs,
                      ...(sourcesChanged(status, sources) ? { sourcesChanged: true } : {}),
                  },
              }
            : {}),
        ...(status.manual ? { manual: status.manual } : {}),
        scheduled: status.scheduled,
    } satisfies Extract<DynamicCompactionPreview, { held: true }>;
}

/**
 * The dynamic section compaction routes (`DYNAMIC_COMPACTION_PATH`, `shared/dynamicCompaction.ts`). None of
 * them calls a model or writes a record, a chat, a lorebook or memory: they read and change the in-memory
 * section store alone (`DynamicSectionStore`), and the next send transmits what it holds.
 *
 * - `GET /:characterId/:chatId`: the preview, `DynamicCompactionPreview`; it changes nothing.
 * - `POST` `{ characterId, chatId, stamp, when }`: `now` puts the compacted snapshot in place for the next send,
 *   `expiry` schedules it for the first send after the assumed cache lifetime. 409 `{ reason }` with a
 *   `DynamicCompactionRefusal`: `busy` while any job holds the chat, `stale` when the stamp is not the preview's
 *   (the section, the schedule, the chat, its memory records or its lore changed, or a first confirmation already
 *   went through), `sourcesChanged` for `now` when the candidate's send started from other lore than there is now.
 * - `DELETE /:characterId/:chatId/schedule`: drops the chat's schedule, answered `unscheduled` also without one.
 *   409 `busy` while any job holds the chat: a send that already took the schedule would carry it out anyway.
 *
 * All are authenticated, rate-limited and epoch-checked (412 `EpochMismatch`); 400 for an id that is not a
 * resource id, 404 for a chat that is gone. The checks and the store call run in one synchronous step, so no
 * send can commit in between.
 */
export function registerDynamicSectionRoutes(
    app: Hono<AppEnv>,
    arg: {
        sections: DynamicSectionStore;
        /** A job of any kind holds the chat. */
        chatHeld: (characterId: string, chatId: string) => boolean;
        store: ResourceStore;
        auth: AuthStore;
        limiter: MiddlewareHandler<AppEnv>;
    },
) {
    const { sections, chatHeld, store, auth, limiter } = arg;
    const limitBody = limitedBody(MAX_BODY_BYTES);
    const authenticated: MiddlewareHandler<AppEnv> = async (c, next) => {
        const denied = await auth.checkAuth(c);
        if (denied) {
            return denied;
        }
        await next();
    };

    app.get(`${DYNAMIC_COMPACTION_PATH}/:characterId/:chatId`, limiter, authenticated, async (c) => {
        const characterId = c.req.param("characterId");
        const chatId = c.req.param("chatId");
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        const revision = store.chatRevision(characterId, chatId);
        if (revision === null) {
            return c.json({ error: "Chat not found" }, 404);
        }
        const busy = chatHeld(characterId, chatId);
        const status = sections.inspect(characterId, chatId);
        const preview: DynamicCompactionPreview = status
            ? previewOf(status, sourcesOf(store, characterId, chatId), busy)
            : { held: false, busy };
        return c.json(preview);
    });

    app.post(DYNAMIC_COMPACTION_PATH, limiter, authenticated, limitBody, async (c) => {
        const read = await readJsonBody(c);
        if (!read.ok) {
            return read.response;
        }
        if (!isPlainObject(read.body)) {
            return c.json({ error: "The body must be an object" }, 400);
        }
        for (const field of ["characterId", "chatId"] as const) {
            if (!isValidResourceId(read.body[field])) {
                return c.json({ error: `${field} must be an id` }, 400);
            }
        }
        if (typeof read.body.stamp !== "string") {
            return c.json({ error: "stamp must be a string" }, 400);
        }
        if (read.body.when !== "now" && read.body.when !== "expiry") {
            return c.json({ error: "when must be now or expiry" }, 400);
        }
        const body = read.body as DynamicCompactionBody;
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        const revision = store.chatRevision(body.characterId, body.chatId);
        if (revision === null) {
            return c.json({ error: "Chat not found" }, 404);
        }
        const refuse = (reason: DynamicCompactionRefusal) => c.json({ error: REFUSAL_TEXT[reason], reason }, 409);
        if (chatHeld(body.characterId, body.chatId)) {
            return refuse("busy");
        }
        const status = sections.inspect(body.characterId, body.chatId);
        if (!status) {
            return refuse("none");
        }
        const sources = sourcesOf(store, body.characterId, body.chatId);
        if (stampOf(status, sources) !== body.stamp) {
            return refuse("stale");
        }
        if (body.when === "now" && sourcesChanged(status, sources)) {
            return refuse("sourcesChanged");
        }
        const result =
            body.when === "now"
                ? sections.compactNow(body.characterId, body.chatId, status.stamp)
                : sections.scheduleCompaction(body.characterId, body.chatId, status.stamp);
        if (!("status" in result)) {
            return refuse(result.outcome);
        }
        return c.json({
            outcome: result.outcome,
            preview: previewOf(result.status, sources, false),
        } satisfies DynamicCompactionAnswer);
    });

    app.delete(`${DYNAMIC_COMPACTION_PATH}/:characterId/:chatId/schedule`, limiter, authenticated, async (c) => {
        const characterId = c.req.param("characterId");
        const chatId = c.req.param("chatId");
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId)) {
            return c.json({ error: "characterId and chatId must be ids" }, 400);
        }
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        const revision = store.chatRevision(characterId, chatId);
        if (revision === null) {
            return c.json({ error: "Chat not found" }, 404);
        }
        if (chatHeld(characterId, chatId)) {
            return c.json({ error: REFUSAL_TEXT.busy, reason: "busy" }, 409);
        }
        const result = sections.cancelSchedule(characterId, chatId);
        if (!("status" in result)) {
            return c.json({ error: REFUSAL_TEXT[result.outcome], reason: result.outcome }, 409);
        }
        return c.json({
            outcome: result.outcome,
            preview: previewOf(result.status, sourcesOf(store, characterId, chatId), false),
        } satisfies DynamicCompactionAnswer);
    });
}
