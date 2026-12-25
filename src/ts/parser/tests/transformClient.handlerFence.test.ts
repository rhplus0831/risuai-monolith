import type { RisuPlugin } from "../../../../shared/plugins";
import type { TransformMode } from "../../../../shared/transform";
import type { RecordKind } from "../../storage/records.svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferred, flush, ok, type Handler } from "./transformClientHarness";

const state = vi.hoisted(() => ({
    current: null as { chaId: string; chatId: string } | null,
    chats: new Map<string, { message: { chatId: string }[]; bindedPersona?: string }>(),
    held: new Set<string>(),
    records: {
        presets: [{ id: "preset-1" }],
        modelPresets: [{ id: "model-1" }],
        personas: [{ id: "persona-1" }],
    } as Record<string, { id: string }[]>,
    plugins: [] as RisuPlugin[],
    handler: null as unknown as Handler,
    calls: [] as { path: string; body: any }[],
    toasts: [] as string[],
}));

const key = (ref: { chaId: string; chatId: string }) => `${ref.chaId}/${ref.chatId}`;

vi.mock("src/lang", () => ({
    language: {
        serverTransformFailed: "Render failed",
        chatBinding: { mismatch: "binding changed" },
        characterVersions: { gone: "This character version was deleted" },
    },
}));
vi.mock("../../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertToast: (text: string) => state.toasts.push(text),
    }),
);
vi.mock("../../network/generationJobs", async () =>
    (await import("src/ts/network/tests/generationJobsMock")).createGenerationJobsMock({
        generationClientId: () => "client-1",
    }),
);
vi.mock("../../plugins/apiV3/pluginContext", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../plugins/apiV3/pluginContext")>()),
    capturePluginContext: (ref: { chaId: string; chatId: string } | null) =>
        ref ? { chatRef: ref, presetId: "preset-1", modelPresetId: "model-1", personaId: "persona-1" } : undefined,
    invokeHook: (hook: (text: string) => unknown, _context: unknown, text: string) => hook(text),
}));
// Script handlers need the replacer permission.
vi.mock("../../plugins/apiV3/permissionStore", async () =>
    (await import("../../plugins/apiV3/tests/permissionStoreMock")).createPermissionStoreMock({
        hasPermissionGrant: () => true,
    }),
);
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());
vi.mock("../../storage/chatStore.svelte", async () =>
    (await import("../../storage/tests/chatStoreMock")).createChatStoreMock({
        currentChatRef: () => state.current,
        chatEntry: (ref: { chaId: string; chatId: string }) => (state.chats.has(key(ref)) ? {} : undefined),
        findChat: (ref: { chaId: string; chatId: string }) => state.chats.get(key(ref)),
        chatWindow: () => ({ startIndex: 0 }),
        heldChatRevision: (ref: { chaId: string; chatId: string }) => (state.held.has(key(ref)) ? "rev-1" : null),
        chatHasUnackedWork: () => false,
        isMessageLocked: () => false,
    }),
);
vi.mock("../../stores.svelte", async () => {
    const { writable } = await import("svelte/store");
    return (await import("src/ts/tests/storesMock")).createStoresMock({ CharEmotion: writable({}) });
});
vi.mock("../../storage/settingsViews.svelte", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../storage/settingsViews.svelte")>();
    return {
        ...actual,
        settings: new Proxy(actual.settings, {
            get(target, property, receiver) {
                return property === "plugins" ? state.plugins : Reflect.get(target, property, receiver);
            },
        }),
        tabSelectionIds: () => ({ presetId: "preset-1", modelPresetId: "model-1", personaId: "persona-1" }),
    };
});
vi.mock("../../storage/serverAuth", async () =>
    (await import("../../storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: async (path, init) => {
            const body = JSON.parse(init!.body as string);
            state.calls.push({ path, body });
            const reply = await state.handler(path, body, init!.signal!);
            if (reply instanceof Response) return reply;
            return Response.json(reply.body, { status: reply.status ?? 200 });
        },
    }),
);
vi.mock("../../storage/records.svelte", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../storage/records.svelte")>();
    return { ...actual, trackedRecord: (kind: RecordKind) => state.records[kind] ?? actual.trackedRecord(kind) };
});

const plugin = (suffix = "A"): RisuPlugin => ({
    name: "display-plugin",
    script: "const suffix = 'loaded';",
    version: "3.0",
    enabled: true,
    arguments: { suffix: "string" },
    realArg: { suffix },
    argMeta: {},
    customLink: [],
});

const display = "display" as TransformMode;

let chatCounter = 0;
function newChat() {
    const ref = { chaId: `fence-cha-${++chatCounter}`, chatId: `fence-chat-${chatCounter}` };
    state.chats.set(key(ref), { message: [{ chatId: "m0" }] });
    state.held.add(key(ref));
    state.current = ref;
    return ref;
}

describe("transformClient handler-change retry recovery", () => {
    const originalRAF = globalThis.requestAnimationFrame;
    const originalCancelRAF = globalThis.cancelAnimationFrame;

    beforeEach(() => {
        vi.useFakeTimers();
        state.calls.length = 0;
        state.toasts.length = 0;
        state.plugins = [];
        vi.stubGlobal("requestAnimationFrame", vi.fn());
        vi.stubGlobal("cancelAnimationFrame", vi.fn());
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
        vi.stubGlobal("requestAnimationFrame", originalRAF);
        vi.stubGlobal("cancelAnimationFrame", originalCancelRAF);
    });

    async function bootWithHook() {
        vi.resetModules();
        const client = await import("../transformClient");
        const resource = await import("../../storage/resourceClient");
        resource.setResourceEpoch("epoch-1");
        const { makeRisuaiAPIV3, createPluginInstanceRecord } = await import("../../plugins/apiV3/v3.svelte");
        const diagnostics = await import("../../diagnostics/collector");
        const loaded = plugin("A");
        state.plugins = [loaded];
        const api = makeRisuaiAPIV3(
            document.createElement("iframe"),
            loaded,
            { name: loaded.name, script: loaded.script },
            createPluginInstanceRecord(),
        );
        return { client, api, diagnostics };
    }

    async function warmProvisional(
        page: Awaited<ReturnType<typeof bootWithHook>>,
        ref: { chaId: string; chatId: string },
    ) {
        state.handler = (path, body) =>
            path === "/api/transform/continue"
                ? {
                      body: {
                          results: body.texts.map((t: any) => ({
                              id: t.id,
                              ok: true,
                              text: `post(${t.text})`,
                              emotions: [],
                              key: "warm-key",
                              cached: false,
                          })),
                      },
                  }
                : {
                      body: {
                          results: [],
                          snapshotId: "snap-warm",
                          pending: body.targets.map((t: any) => ({ id: t.id, text: `pre(${t.source})` })),
                      },
                  };
        const first = page.client.serverProcessScript(
            { chaId: ref.chaId, type: "simple" },
            "row",
            "editdisplay",
            0,
            {},
            page.client.captureTransform(0)!,
            "message",
        );
        await flush();
        expect((await first).data).toBe("post(pre(row):A)");
        state.calls.length = 0;
        state.toasts.length = 0;
    }

    function installMissHandler() {
        let snap = 0;
        state.handler = (path, body) => {
            if (path === "/api/transform/continue") {
                return { body: { results: [] } };
            }
            if (body.targets.some((t: any) => t.source === undefined)) {
                return { body: { results: [], needSource: body.targets.map((t: any) => ({ id: t.id })) } };
            }
            return {
                body: {
                    results: [],
                    snapshotId: `snap-${++snap}`,
                    pending: body.targets.map((t: any) => ({ id: t.id, text: `pre(${t.source})` })),
                },
            };
        };
    }

    it("shows the deleted-version reason when a display transform receives a 409", async () => {
        const ref = newChat();
        const page = await bootWithHook();
        state.handler = () => ({ status: 409, body: { error: "characterVersionGone", versionId: "v1" } });
        const pending = page.client.serverProcessScript(
            { chaId: ref.chaId, type: "simple" },
            "Raw text",
            "editdisplay",
            0,
            {},
            page.client.captureTransform(0)!,
            "message",
        );
        await flush();
        expect((await pending).data).toBe("Raw text");
        expect(state.toasts).toEqual(["Render failed: This character version was deleted"]);
    });

    it.each(["exhausted retries", "expired deadline"] as const)(
        "corrects warm provisional text via onProvisional when handler changes end with %s",
        async (mode) => {
            const ref = newChat();
            const page = await bootWithHook();
            let hold: ReturnType<typeof deferred<void>> | null = null;
            await page.api.addRisuScriptHandler(display, async (text) => {
                if (hold) await hold.promise;
                return `${text}:${await page.api.getArgument("suffix")}`;
            });
            await warmProvisional(page, ref);

            hold = deferred<void>();
            installMissHandler();

            const onProvisional = vi.fn();
            const captured = page.client.captureTransform(0)!;
            captured.onProvisional = onProvisional;
            const result = await page.client.serverProcessScript(
                { chaId: ref.chaId, type: "simple" },
                "row",
                "editdisplay",
                0,
                {},
                captured,
                "message",
            );
            expect(result.data).toBe("post(pre(row):A)");

            const changes = mode === "exhausted retries" ? ["B", "C", "D"] : ["B"];
            for (let i = 0; i < changes.length; i++) {
                await flush();
                const sourcePosts = state.calls.filter(
                    (c) => c.path === "/api/transform" && c.body.targets.every((t: any) => t.source !== undefined),
                );
                expect(sourcePosts).toHaveLength(i + 1);
                await page.api.setArgument("suffix", changes[i]);
                if (mode === "expired deadline") {
                    vi.setSystemTime(Date.now() + 29_000);
                }
                const nextHold = deferred<void>();
                const release = hold;
                hold = nextHold;
                release.resolve();
                await flush();
            }

            expect(onProvisional).toHaveBeenCalledTimes(1);
            expect(onProvisional).toHaveBeenCalledWith(
                expect.objectContaining({
                    replaced: true,
                    outcome: expect.objectContaining({ text: "row", source: "row" }),
                }),
            );
            expect(state.toasts).toHaveLength(1);
        },
    );

    it("cancels an obsolete render without retrying when the handler arguments change", async () => {
        const ref = newChat();
        const page = await bootWithHook();
        let hold: ReturnType<typeof deferred<void>> | null = null;
        await page.api.addRisuScriptHandler(display, async (text) => {
            if (hold) await hold.promise;
            return `${text}:${await page.api.getArgument("suffix")}`;
        });
        await warmProvisional(page, ref);

        hold = deferred<void>();
        installMissHandler();

        const event = vi.spyOn(page.diagnostics, "recordClientEvent");
        const onProvisional = vi.fn();
        const captured = page.client.captureTransform(0)!;
        captured.onProvisional = onProvisional;
        const result = await page.client.serverProcessScript(
            { chaId: ref.chaId, type: "simple" },
            "row",
            "editdisplay",
            0,
            {},
            captured,
            "message",
        );
        expect(result.data).toBe("post(pre(row):A)");
        await flush();
        const upload = state.calls.at(-1)!;
        const beforeChange = state.calls.length;
        page.client.rerenderMessage(ref, "m0");
        await page.api.setArgument("suffix", "B");
        // A mistaken fresh request would succeed, so the absence of a failure toast alone is inconclusive.
        state.handler = (_path, body) => ({
            body: { results: (body.targets ?? []).map(({ id }: { id: string }) => ok(id, "unexpected retry")) },
        });
        hold.resolve();
        await flush();

        expect(upload).toMatchObject({ path: "/api/transform", body: { targets: [{ source: "row" }] } });
        const remaining = state.calls.slice(beforeChange);
        expect(remaining.map(({ path }) => path)).toEqual(["/api/transform/continue"]);
        expect(remaining[0].body.snapshotId).toBe("snap-1");
        expect(remaining[0].body.texts).toEqual([{ id: upload.body.targets[0].id, cancelled: true }]);
        expect(onProvisional).not.toHaveBeenCalled();
        expect(state.toasts).toEqual([]);
        expect(event).not.toHaveBeenCalledWith({ kind: "notice", notice: "transformFailed" });
    });
});
