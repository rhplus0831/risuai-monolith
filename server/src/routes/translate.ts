import type { Hono, MiddlewareHandler } from "hono";
import { RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import { TRANSLATE_MESSAGE_PATH, type TranslateCancelAnswer } from "../../../shared/translation/route.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { isValidResourceId, type ResourceStore } from "../data/resourceStore.ts";
import { readJsonBody } from "../http/body.ts";
import { compressedJson } from "../http/compressedJson.ts";
import type { TranslateMessageRequest, TranslationRunner } from "../translation/runner.ts";
import type { AppEnv } from "../types.ts";
import type { AuthStore } from "./auth.ts";
import { limitedBody } from "./limitedBody.ts";

export { TRANSLATE_MESSAGE_PATH };

/** The body holds ids, flags and a hash only. */
const MAX_TRANSLATE_BODY_BYTES = 16 * 1024;

const ID_FIELDS = ["characterId", "chatId", "messageId", "presetId", "modelPresetId", "personaId"] as const;

function parseTranslateMessage(body: Record<string, unknown>): TranslateMessageRequest | string {
    for (const field of ID_FIELDS) {
        if (!isValidResourceId(body[field])) {
            return `${field} must be an id`;
        }
    }
    if (body.force !== undefined && typeof body.force !== "boolean") {
        return "force must be a boolean";
    }
    if (body.replaces !== undefined && body.replaces !== null && typeof body.replaces !== "string") {
        return "replaces must be a string or null";
    }
    if (body.follow !== undefined && typeof body.follow !== "boolean") {
        return "follow must be a boolean";
    }
    return {
        characterId: body.characterId as string,
        chatId: body.chatId as string,
        messageId: body.messageId as string,
        presetId: body.presetId as string,
        modelPresetId: body.modelPresetId as string,
        personaId: body.personaId as string,
        force: body.force === true,
        replaces: body.replaces as string | null | undefined,
        follow: body.follow === true,
    };
}

/**
 * `POST /api/translate/message`: translates one stored message on the server
 * (`server/src/translation/runner.ts`) and answers `{ outcome, translation }` as JSON (`applied`,
 * `ignored` with `translation: null`, or `fresh`). The body is
 * `{ characterId, chatId, messageId, presetId, modelPresetId, personaId, force?, replaces?, follow? }`, the
 * ids the chat displays with (`chatDisplayIds`). Authenticated before the body is read, rate-limited, the
 * body capped at 16 KiB (413; malformed bodies are 400), the resource epoch checked (412 `EpochMismatch`).
 * The run does not end when the tab goes away. 404 for a chat, message, preset, model preset, or
 * persona that is gone; 409 `chatTrashed`, `generating` (a generation owns the message),
 * `chatBindingMismatch` (an id that is not the chat's bound one), `characterVersionGone` with
 * `versionId` (the chat is pinned to a character version snapshot that is gone), or a chat replaced
 * meanwhile;
 * 409 `staleEditedTranslation` (not forced, a hand edit of an older text) or `editedTranslation` (forced, a
 * hand edit that `replaces` does not name), with the hand edit's hash as `edit`;
 * 409 `cancelled` when the run was cancelled;
 * 429 past the running cap; 502 when the translation
 * request failed; 503 during maintenance and shutdown (Retry-After: 5); 504 past the deadline.
 *
 * `DELETE /api/translate/message/:characterId/:chatId/:messageId` cancels the message's run in
 * flight and answers `{ cancelled }` (`TranslateCancelAnswer`): false when no run was in flight.
 * Authenticated and rate-limited like the POST; 400 for an invalid id, 412 `EpochMismatch`.
 */
export function registerTranslateRoutes(
    app: Hono<AppEnv>,
    arg: { runner: TranslationRunner; store: ResourceStore; auth: AuthStore; limiter: MiddlewareHandler<AppEnv> },
) {
    const { runner, store, auth, limiter } = arg;
    const limitBody = limitedBody(MAX_TRANSLATE_BODY_BYTES);
    const authenticated: MiddlewareHandler<AppEnv> = async (c, next) => {
        const denied = await auth.checkAuth(c);
        if (denied) {
            return denied;
        }
        await next();
    };

    app.post(TRANSLATE_MESSAGE_PATH, limiter, authenticated, limitBody, async (c) => {
        const read = await readJsonBody(c);
        if (!read.ok) {
            return read.response;
        }
        if (!isPlainObject(read.body)) {
            return c.json({ error: "The body must be an object" }, 400);
        }
        const body = parseTranslateMessage(read.body);
        if (typeof body === "string") {
            return c.json({ error: body }, 400);
        }
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        const result = await runner.translate(body);
        c.header("Cache-Control", "no-store");
        if (result.ok) {
            return compressedJson(c, { outcome: result.outcome, translation: result.translation });
        }
        if (result.status === 503) {
            c.header("Retry-After", "5");
        }
        return c.json(
            {
                error: result.error,
                ...(result.problems ? { problems: result.problems } : {}),
                ...(result.versionId !== undefined ? { versionId: result.versionId } : {}),
                ...(result.edit !== undefined ? { edit: result.edit } : {}),
            },
            result.status,
        );
    });

    app.delete(`${TRANSLATE_MESSAGE_PATH}/:characterId/:chatId/:messageId`, limiter, authenticated, (c) => {
        c.header("Cache-Control", "no-store");
        const characterId = c.req.param("characterId");
        const chatId = c.req.param("chatId");
        const messageId = c.req.param("messageId");
        if (!isValidResourceId(characterId) || !isValidResourceId(chatId) || !isValidResourceId(messageId)) {
            return c.json({ error: "characterId, chatId and messageId must be ids" }, 400);
        }
        if (c.req.header(RESOURCE_EPOCH_HEADER) !== store.epoch()) {
            return c.json({ error: "EpochMismatch", epoch: store.epoch() }, 412);
        }
        const cancelled = runner.cancel({ characterId, chatId, messageId });
        return c.json({ cancelled } satisfies TranslateCancelAnswer);
    });
}
