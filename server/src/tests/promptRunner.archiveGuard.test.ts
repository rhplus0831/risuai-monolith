// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import {
    api,
    batch,
    bodies,
    job,
    modelPresetId,
    personaId,
    presetId,
    readChat,
    runnerStore,
    seedCharacter,
    server,
    texts,
} from "./promptRunnerHarness.ts";

// Archive guards in `server/src/prompt/runner.ts` and `server/src/jobs/generationJobs.ts`:
// - If an owner converts to an archived group across an await during the input stage or before the
//   pre-assembly owner refresh, the runner ends the job with 409 `groupArchived` without writing
//   the delayed user message or calling the provider.
// - `generationJobs.create` directly refuses `kind: "group"` with 400.

async function archiveStoredCharacter(chaId: string) {
    const res = await api(`/api/resources/characters/${encodeURIComponent(chaId)}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const saved = await batch({
        ops: [
            {
                kind: "characters",
                id: chaId,
                baseRevision: res.body.revision,
                data: { ...res.body.data, type: "group", characters: [] },
            },
        ],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
}

describe("prompt runner archive guards", () => {
    it("refuses with 409 groupArchived when the owner becomes a group during the input stage callback", async () => {
        const chaId = await seedCharacter({
            name: "Ann",
            messages: [{ role: "char", chatId: "g1", data: "Hello." }],
        });
        bodies.length = 0;

        const run = await job(
            "send",
            chaId,
            { input: "Delayed send", userMessageId: "u-delayed" },
            {
                hooks: { ...NO_GENERATION_HOOKS, scripts: ["editinput" as const] },
                answerCallback: async (event) => {
                    await archiveStoredCharacter(chaId);
                    return { outcome: "answered", value: event.payload.text };
                },
            },
        );

        expect(run.status).toBe(200);
        expect(run.terminal).toMatchObject({
            type: "error",
            reason: "failed",
            status: 409,
            code: "groupArchived",
        });
        expect(bodies).toHaveLength(0);
        expect(texts(await readChat(chaId))).toEqual(["char:Hello."]);
    });

    it("refuses with 409 groupArchived when the pre-assembly owner refresh sees an archived group", async () => {
        const chaId = await seedCharacter({
            name: "Ann",
            messages: [
                { role: "char", chatId: "g1", data: "Hello." },
                { role: "user", chatId: "u-existing", data: "Already here" },
            ],
        });
        bodies.length = 0;

        // `loadRunScope` reads the normal character initially; when pre-assembly `refreshCharacter`
        // checks `revisionOf`, report a newer revision and serve the converted archived group from
        // `store.get` so `requireSendOwner()` refuses before prompt assembly.
        const realRevisionOf = runnerStore.revisionOf.bind(runnerStore);
        const realGet = runnerStore.get.bind(runnerStore);
        let refreshed = false;
        const revSpy = vi.spyOn(runnerStore, "revisionOf").mockImplementation((kind, id) => {
            const rev = realRevisionOf(kind, id);
            if (kind.name === "characters" && id === chaId && rev) {
                refreshed = true;
                return `${rev}-archived`;
            }
            return rev;
        });
        const getSpy = vi.spyOn(runnerStore, "get").mockImplementation((kind, id) => {
            const record = realGet(kind, id);
            if (refreshed && kind.name === "characters" && id === chaId && record) {
                return {
                    ...record,
                    revision: `${record.revision}-archived`,
                    data: { ...(record.data as Record<string, unknown>), type: "group", characters: [] },
                };
            }
            return record;
        });

        try {
            const run = await job("continue", chaId, { input: "" });
            expect(run.status).toBe(200);
            expect(refreshed).toBe(true);
            expect(run.terminal).toMatchObject({
                type: "error",
                reason: "failed",
                status: 409,
                code: "groupArchived",
            });
            expect(bodies).toHaveLength(0);
        } finally {
            revSpy.mockRestore();
            getSpy.mockRestore();
        }
    });

    it("refuses kind: group directly at generationJobs.create", async () => {
        const chaId = await seedCharacter({
            name: "Ann",
            messages: [{ role: "char", chatId: "g1", data: "Hello." }],
        });

        const admission = server.context.generationJobs.create(
            {
                kind: "group",
                clientId: "tab",
                context: {
                    characterId: chaId,
                    chatId: "k",
                    presetId,
                    modelPresetId,
                    personaId,
                    mode: "normal",
                    input: "hi",
                    chatRevision: runnerStore.chatRevision(chaId, "k")!,
                },
            },
            runnerStore.epoch(),
        );

        expect(admission).toEqual({
            ok: false,
            status: 400,
            body: { error: 'kind "group" is no longer accepted' },
        });
    });
});
