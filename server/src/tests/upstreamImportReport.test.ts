// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { UPSTREAM_IMPORT_PREPARE_PATH, type UpstreamImportPrepared } from "../../../shared/upstreamBackup.ts";
import { convertUpstreamDatabase } from "../data/upstream/importDatabase.ts";
import { stageUpstreamImport } from "../data/upstream/importStage.ts";
import { encodeBlockSave } from "./fixtures/upstream/blockSave.ts";
import { UPSTREAM_FIXTURE_DATABASE } from "./fixtures/upstream/database.ts";
import { buildArchive, createResourceTestClient, type ResourceTestClient } from "./testSupport.ts";

let server: ResourceTestClient | undefined;

afterEach(async () => {
    await server?.close();
    server = undefined;
    vi.useRealTimers();
});

describe("upstream import report", () => {
    it("repairs a null greeting flag on upstream import and keeps the chat and its messages", () => {
        const message = [{ chatId: "m", role: "user", data: "Keep this message" }];
        const imported = convertUpstreamDatabase(
            {
                formatversion: 5,
                characters: [
                    {
                        chaId: "c",
                        name: "Storyteller",
                        onboarding: "invalid",
                        chats: [
                            { id: "legacy", name: "Legacy", message, firstMessageDisabled: null, onboardingDone: null },
                            {
                                id: "current",
                                name: "Current",
                                message: [],
                                firstMessageDisabled: true,
                                onboardingDone: true,
                            },
                        ],
                    },
                ],
            },
            { now: 1 },
        );
        expect(imported.chats.map(({ chatId }) => chatId)).toEqual(["legacy", "current"]);
        expect(imported.chats[0].ops[0]).toMatchObject({
            op: "create",
            chat: { id: "legacy", name: "Legacy", message },
        });
        expect(imported.chats[0].ops[0]).not.toHaveProperty("chat.firstMessageDisabled");
        expect(imported.chats[0].ops[0]).not.toHaveProperty("chat.onboardingDone");
        expect(imported.chats[1].ops[0]).toHaveProperty("chat.firstMessageDisabled", true);
        expect(imported.chats[1].ops[0]).toHaveProperty("chat.onboardingDone", true);
        expect(imported.characters[0]).not.toHaveProperty("onboarding");
        expect(imported.report.excluded.map(({ code }) => code)).toContain("invalid-data");
        expect(imported.report.excluded.map(({ code }) => code)).not.toContain("invalid-chat");
    });

    it("reports every raw SaveKV namespace under its own excluded code", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        server = await createResourceTestClient({
            upstreamImport: { runner: (input, { onProgress }) => stageUpstreamImport(input, onProgress) },
        });
        // More than five names, including a literal kv: prefix that belongs to the namespace.
        const namespaces = ["plugin:notes", "preferences", "kv:literal", "한글", "alpha", "beta", "seventh"];
        const kv = Object.fromEntries(namespaces.map((name) => [name, { value: "left out" }]));
        const archive = buildArchive([["database.risudat", encodeBlockSave(UPSTREAM_FIXTURE_DATABASE, { kv })]]);
        const response = await server.request(UPSTREAM_IMPORT_PREPARE_PATH, {
            method: "POST",
            headers: { "content-type": "application/octet-stream" },
            body: archive,
        });
        expect(response.status).toBe(200);
        const result = JSON.parse((await response.text()).trim().split("\n").at(-1)!) as UpstreamImportPrepared;
        expect(result.report.excluded.filter(({ code }) => code === "savekv-namespace")).toEqual([
            { code: "savekv-namespace", count: 7, examples: expect.arrayContaining(namespaces) },
        ]);
        expect(result.report.excluded.find(({ code }) => code === "unknown-setting")?.examples ?? []).not.toEqual(
            expect.arrayContaining([expect.stringMatching(/^kv:/)]),
        );
    });
});
