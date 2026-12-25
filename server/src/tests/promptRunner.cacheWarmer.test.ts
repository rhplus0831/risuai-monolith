// @vitest-environment node
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { extractCardSnapshot } from "../../../shared/characterVersions.ts";
import { CHAT_HISTORY_RUN_PATH } from "../../../shared/chatHistory.ts";
import {
    answerWith,
    askOoc,
    chatOps,
    CLOUD,
    editMemory,
    heldWarm,
    memorySettings,
    onTheWire,
    post,
    QUIET_WAIT_MS,
    readPage,
    readRecord,
    routeAnthropic,
    seen,
    send,
    sendAndWarm,
    setUp,
    setUpHypaV3,
    TEXT,
    trash,
    trashPage,
    UNCACHED,
    WARM_WAIT_MS,
    warmsWithin,
    whileAsked,
    type World,
    write,
    writeKey,
    writeSecret,
} from "./cacheWarmerWorld.ts";
import {
    batch,
    claudeAnswer,
    ef,
    job,
    modelPresetId,
    patchPreset,
    patchProviders,
    personaId,
    presetId,
    profileId,
    providerState,
    providerUrl,
    readChat,
    requests,
    rootDir,
    runnerStore,
    runnerTokens,
    server,
    trig,
    v,
} from "./promptRunnerHarness.ts";
import { setCharacterVersions } from "./testSupport.ts";

// The Claude cache warmer behind whole requests: what a person takes back is not sent again on its own, neither with the
// registered request nor with one that was under way, while ordinary use of the chat keeps the renewals going.

type Change = (world: World) => Promise<unknown>;
const without = (id: string) => (list: any[]) => list.filter((entry) => entry.id !== id);
const patched = (id: string, patch: Record<string, unknown>) => (list: any[]) =>
    list.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry));
const setMeta =
    (set: Record<string, unknown>): Change =>
    ({ chaId }) =>
        chatOps(chaId, { op: "meta", set });
const memory =
    (edit: Record<string, unknown>): Change =>
    ({ chaId }) =>
        editMemory(chaId, edit);
const connection =
    (patch: Record<string, unknown>): Change =>
    (world) =>
        patchPreset("modelProfiles", world.connection, patch);

const deleteLore: Change = ({ chaId }) =>
    write("characters", (data) => ({ ...data, globalLore: without(CLOUD.id)(data.globalLore) }), chaId);
const switchLoreOff = setMeta({ loreOverrides: [{ entry: CLOUD, off: true }] });
const deleteModuleLore: Change = ({ module }) => write("modules", patched(module, { lorebook: [] }));
const deleteFact = memory({ kind: "factDelete", factId: "fact" });
const pageToNever = memory({ kind: "page", pageId: "ada", contextMode: "never" });
const trashChat: Change = ({ chaId }) => trash("chat", chaId);
const replaceKey: Change = ({ key }) => writeKey(key, "fake-new");
const deleteKey: Change = ({ key }) => write("credentials", without(key));
const deleteConnection: Change = (world) => write("modelProfiles", without(world.connection));

const texts: [what: string, text: string, change: Change][] = [
    ["a lore entry is deleted from the character", TEXT.lore, deleteLore],
    ["a lore entry is switched off for the chat", TEXT.lore, switchLoreOff],
    ["an entry is deleted from a module", TEXT.moduleLore, deleteModuleLore],
    [
        "an entry is deleted from the chat's own lore",
        TEXT.chatLore,
        ({ chaId }) => chatOps(chaId, { op: "patchLore", field: "localLore", order: [], remove: ["chat-lore"] }),
    ],
    ["a memory fact is deleted", TEXT.fact, deleteFact],
    ["a memory fact is hidden", TEXT.fact, memory({ kind: "factSuppress", factId: "fact", suppressed: true })],
    ["a memory fact is made secret", TEXT.fact, memory({ kind: "factEdit", factId: "fact", visibility: "secret" })],
    [
        "a condition is deleted from a memory page",
        TEXT.condition,
        memory({ kind: "entryDelete", pageId: "ada", entryId: "condition" }),
    ],
    [
        "a section is deleted from a memory page",
        TEXT.identity,
        memory({ kind: "sectionDelete", pageId: "ada", heading: "identity" }),
    ],
    [
        "a relationship is deleted from a memory page",
        TEXT.standing,
        async ({ chaId }) => {
            const relationshipId = (await readPage(chaId, "ada")).relationships![0].id;
            await editMemory(chaId, { kind: "relationshipDelete", pageId: "ada", relationshipId });
        },
    ],
    ["a memory page is set to never", TEXT.identity, pageToNever],
    ["a memory page is moved to the trash", TEXT.identity, ({ chaId }) => trashPage(chaId, "ada")],
    ["a memory event is retracted", TEXT.event, memory({ kind: "event", eventId: "event", repair: "retract" })],
    [
        "a message is deleted together with what the memory recorded from it",
        TEXT.event,
        ({ chaId }) => chatOps(chaId, { op: "remove", ids: ["u"], retract: true }),
    ],
    [
        "the persona's text is taken out",
        TEXT.persona,
        () => write("personas", patched(personaId, { personaPrompt: "" })),
    ],
    [
        "a text is taken out of the prompt preset",
        TEXT.rules,
        async () => {
            const { data } = await readRecord("presets");
            const { promptTemplate } = data.find((entry: any) => entry.id === presetId);
            await patchPreset("presets", presetId, { promptTemplate: promptTemplate.slice(1) });
        },
    ],
    ["the chat is moved to the trash", TEXT.condition, trashChat],
    ["the character is moved to the trash", TEXT.lore, ({ chaId }) => trash("character", chaId)],
];
const settings: [what: string, change: Change][] = [
    ["automatic renewal is switched off", () => patchProviders({ claudeRetrivalCaching: false })],
    ["the connection's URL changes", (world) => connection({ forceReplaceUrl: `${providerUrl}/moved` })(world)],
    ["the connection's model changes", connection({ customProxyRequestModel: "other" })],
    ["the connection takes another key", (world) => connection({ credentialId: `${world.key}-other` })(world)],
    ["the connection is deleted", deleteConnection],
    [
        "the model preset takes another connection",
        () => patchPreset("modelPresets", modelPresetId, { mainSlot: { profileId } }),
    ],
    ["the key's value is replaced", replaceKey],
    ["the key's value is cleared", ({ key }) => writeKey(key, null)],
    ["the key is deleted", deleteKey],
];

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** Gives the chat the tools of the built-in `mcp` server and lets the model call `name` in its next answer. */
async function letModelCall({ chaId, module }: World, mcp: string, name: string, input: Record<string, unknown>) {
    const tools = `${module}-tools`;
    await write("modules", (all) => [...all, { id: tools, name: "Tools", description: "", mcp: { url: mcp } }]);
    await chatOps(chaId, { op: "meta", set: { modules: [module, tools] } });
    const { respond } = providerState;
    let called = false;
    providerState.respond = (record) => {
        if (called) return respond!(record);
        called = true;
        return { json: { content: [{ type: "tool_use", id: "toolu_1", name, input }], usage: UNCACHED } };
    };
}

/** Translates the newest message of the chat. */
async function translateReply(chaId: string) {
    const messageId = (await readChat(chaId)).data.message.at(-1).chatId;
    const ids = { characterId: chaId, chatId: "k", messageId, presetId, modelPresetId, personaId };
    const answer = await onTheWire(() => post("/api/translate/message", { ...ids, force: true }));
    expect(answer).toMatchObject({ outcome: "applied" });
}

describe("the registered request, once a person takes back what it carries", () => {
    it.each(texts)("is not sent again after %s", async (_, text, change) => {
        const world = await setUp();
        expect((await sendAndWarm(world.chaId)).texts).toContain(text);
        await change(world);
        expect((await warmsWithin(QUIET_WAIT_MS)).map(seen)).toEqual([]);
    });

    it("is not sent again after a HypaV3 summary is deleted", async () => {
        const { chaId } = await setUpHypaV3();
        expect((await sendAndWarm(chaId)).texts).toContain(TEXT.summary);
        await chatOps(chaId, { op: "meta", set: { hypaV3Data: { summaries: [] } } });
        expect((await warmsWithin(QUIET_WAIT_MS)).map(seen)).toEqual([]);
    });

    it.each(settings)("stops while it is on its way, for good, after %s", async (_, change) => {
        const world = await setUp();
        await send(world.chaId);
        const renewal = await heldWarm();
        expect(seen(requests.at(-1)!)).toMatchObject({ key: `fake-${world.key}`, model: "model" });
        expect(renewal.signal.aborted).toBe(false);
        await change(world);
        expect(renewal.signal.aborted).toBe(true);
        await renewal.release();
        expect((await warmsWithin(QUIET_WAIT_MS)).map(seen)).toEqual([]);
    });

    it.each([
        ["replaced", "fake-default-new"],
        ["cleared", null],
    ])("is not sent again after the provider's default key is %s", async (_, value) => {
        routeAnthropic();
        const secret = { kind: "flat", field: "claudeAPIKey" } as const;
        await writeSecret(secret, "fake-default-old");
        const { chaId } = await setUp({ modelId: "claude-sonnet-4-5-20250929", credentialId: undefined });
        expect((await sendAndWarm(chaId)).key).toBe("fake-default-old");
        await writeSecret(secret, value);
        expect((await warmsWithin(QUIET_WAIT_MS)).map(seen)).toEqual([]);
    });

    it("is not sent again when an out-of-character answer registered it", async () => {
        const world = await setUp();
        await askOoc(world.chaId);
        expect((await warmsWithin(WARM_WAIT_MS)).map((warm) => seen(warm).texts)).toEqual([
            expect.arrayContaining([TEXT.lore]),
        ]);
        await deleteLore(world);
        expect((await warmsWithin(QUIET_WAIT_MS)).map(seen)).toEqual([]);
    });

    describe("with the history in front of its last marker", () => {
        beforeEach(() =>
            patchPreset("presets", presetId, {
                promptTemplate: [
                    { type: "description" },
                    { type: "chat", rangeStart: 0, rangeEnd: "end" },
                    { type: "dynamic" },
                ],
            }),
        );
        const renewalsWith = async (text: string, ms: number) =>
            (await warmsWithin(ms)).map((warm) => JSON.stringify(warm.body).includes(text));

        it("is not sent again after an out-of-character question is deleted", async () => {
            const { chaId } = await setUp();
            await send(chaId);
            await askOoc(chaId);
            expect(await renewalsWith("Why?", WARM_WAIT_MS)).toEqual([true]);
            await chatOps(chaId, { op: "meta", mergeUnset: { oocLog: ["q"] } });
            expect(await renewalsWith("Why?", QUIET_WAIT_MS)).toEqual([]);
        });

        it("is not sent again after a picture is deleted", async () => {
            routeAnthropic();
            await writeSecret({ kind: "flat", field: "claudeAPIKey" }, "fake-default");
            const { chaId } = await setUp({ modelId: "claude-sonnet-4-5-20250929", credentialId: undefined });
            const file = path.join(rootDir, "save", "assets", "kite.png");
            mkdirSync(path.dirname(file), { recursive: true });
            writeFileSync(file, Buffer.from(PNG, "base64"));
            const data = { name: "kite", ext: "png", type: "image", asset: "assets/kite.png", width: 1, height: 1 };
            const picture = { kind: "inlays", id: "kite" };
            const { body: saved } = await batch({ ops: [{ ...picture, baseRevision: null, data }] });
            await send(chaId, "See {{inlay::kite}}");
            await send(chaId, "Next.");
            expect(await renewalsWith(PNG, WARM_WAIT_MS)).toEqual([true]);
            const baseRevision = saved.results[0].revision;
            expect((await batch({ ops: [{ ...picture, baseRevision, delete: true }] })).status).toBe(200);
            expect(await renewalsWith(PNG, QUIET_WAIT_MS)).toEqual([]);
        });
    });

    it("is not sent again when a streamed reply registered it", async () => {
        await patchProviders({ useStreaming: true });
        const world = await setUp();
        expect((await sendAndWarm(world.chaId)).texts).toContain(TEXT.lore);
        expect(requests[0].body.stream).toBe(true);
        await switchLoreOff(world);
        expect((await warmsWithin(QUIET_WAIT_MS)).map(seen)).toEqual([]);
    });

    it("is not sent again when a translation registered it", async () => {
        const { chaId, connection } = await setUp();
        const translateWith = (prompt: string) =>
            write("translatorPresets", ({ items, ...data }) => ({
                ...data,
                items: items.map(({ steps: [step], ...item }: any) => ({
                    ...item,
                    steps: [{ ...step, prompt, model: { mode: "profile", profileId: connection } }],
                })),
            }));
        await translateWith("Into {{slot}}, as a ballad.");
        // The request-wide marker, which every request on the connection gets.
        const marker: [string, string] = ["cache_control", 'json::{"type":"ephemeral"}'];
        await patchProviders({ additionalParams: [marker], applyAdditionalParamsToAll: true });
        await send(chaId);
        await translateReply(chaId);
        const warms = await warmsWithin(WARM_WAIT_MS);
        expect(warms).toHaveLength(1);
        expect(JSON.stringify(warms[0].body)).toContain("as a ballad");
        await translateWith("");
        expect((await warmsWithin(QUIET_WAIT_MS)).map(seen)).toEqual([]);
    });

    it("is not sent again when a reply that used a tool registered it", async () => {
        const world = await setUp();
        await letModelCall(world, "internal:dice", "rollDice", { notation: "1d1" });
        expect((await sendAndWarm(world.chaId)).texts).toContain(TEXT.condition);
        expect(JSON.stringify(requests[1].body)).toContain("tool_result");
        await memory({ kind: "entryDelete", pageId: "ada", entryId: "condition" })(world);
        expect((await warmsWithin(QUIET_WAIT_MS)).map(seen)).toEqual([]);
    });
});

describe("a request that was under way when a person took back what it carries", () => {
    it("is registered when nothing changed meanwhile", async () => {
        const world = await setUp();
        await whileAsked(
            () => send(world.chaId),
            async () => {},
        );
        expect(await warmsWithin(WARM_WAIT_MS)).toHaveLength(1);
    });

    it.each([
        ...settings,
        ["a lore entry is deleted from the character", deleteLore],
        ["a lore entry is switched off for the chat", switchLoreOff],
        ["an entry is deleted from a module", deleteModuleLore],
    ] as [string, Change][])("is not registered by a send during which %s", async (_, change) => {
        const world = await setUp();
        await whileAsked(
            () => send(world.chaId),
            () => change(world),
        );
        expect((await warmsWithin(QUIET_WAIT_MS)).map(seen)).toEqual([]);
    });

    it.each([
        ["a memory fact is deleted", deleteFact],
        ["a memory page is set to never", pageToNever],
        ["a lore entry is switched off for the chat", switchLoreOff],
        ["the chat is moved to the trash", trashChat],
    ])("is not registered by an out-of-character answer during which %s", async (_, change) => {
        const world = await setUp();
        await whileAsked(
            () => askOoc(world.chaId),
            () => change(world),
        );
        expect((await warmsWithin(QUIET_WAIT_MS)).map(seen)).toEqual([]);
    });

    it("is not registered by an out-of-character answer whose prompt was made before the change", async () => {
        const world = await setUp();
        const count = runnerTokens.count.bind(runnerTokens);
        const counting = vi.spyOn(runnerTokens, "count").mockImplementationOnce(async (...args) => {
            await deleteLore(world);
            return count(...args);
        });
        onTestFinished(() => counting.mockRestore());
        await askOoc(world.chaId);
        expect(seen(requests[0]).texts).toContain(TEXT.lore);
        expect((await warmsWithin(QUIET_WAIT_MS)).map(seen)).toEqual([]);
    });

    /** A send whose first round, held while `change` runs, registers nothing itself; then what is renewed. */
    async function warmsAfterContinue(change: Change) {
        await patchProviders({ autoContinueChat: true });
        const world = await setUp();
        const { respond } = providerState;
        providerState.respond = (record) =>
            requests.length > 1 ? respond!(record) : claudeAnswer("Then hail", UNCACHED);
        await whileAsked(
            () => send(world.chaId),
            () => change(world),
        );
        // The Continue round began after the change, still with the settings its send was admitted with.
        expect(requests.map((sent) => seen(sent).key)).toEqual([`fake-${world.key}`, `fake-${world.key}`]);
        return warmsWithin(WARM_WAIT_MS);
    }
    it("is registered by a Continue round when nothing changed before it", async () => {
        expect(await warmsAfterContinue(async () => {})).toHaveLength(1);
    });
    it.each([
        ["the key's value is replaced", replaceKey],
        ["the key is deleted", deleteKey],
        ["the connection is deleted", deleteConnection],
    ])("is not registered by a Continue round that began after %s", async (_, change) => {
        expect((await warmsAfterContinue(change)).map(seen)).toEqual([]);
    });

    it("is not registered by a reply in which the person let a tool delete a lore entry", async () => {
        const world = await setUp();
        await letModelCall(world, "internal:risuai", "risu-delete-character-lorebook", { id: "", name: CLOUD.comment });
        await send(world.chaId, "Hello.", { answerQuestion: () => true });
        expect((await readRecord("characters", world.chaId)).data.globalLore).not.toContainEqual(
            expect.objectContaining({ id: CLOUD.id }),
        );
        expect(seen(requests[1]).texts).toContain(TEXT.lore);
        expect((await warmsWithin(QUIET_WAIT_MS)).map(seen)).toEqual([]);
    });
});

describe("the registered request in ordinary use of the chat", () => {
    /** What the memory writer answers for one window. */
    const recorded = (title: string) =>
        JSON.stringify({
            title,
            summary: title,
            participants: [],
            storyTime: { text: "" },
            keyLines: [],
            stateChanges: [],
            knowledge: [],
            relationshipShifts: [],
            openThreads: { add: [], close: [], transitions: [] },
        });
    const uses: [what: string, use: Change][] = [
        ["nothing else happens", async () => {}],
        [
            "the reply is translated",
            async ({ chaId }) => {
                answerWith("Translated.");
                await translateReply(chaId);
            },
        ],
        [
            "a chat history pass runs",
            async () => {
                const { result } = await post(CHAT_HISTORY_RUN_PATH, {});
                expect(result.captured).toBeGreaterThan(0);
            },
        ],
        [
            "the prompt is previewed",
            async ({ chaId }) => {
                for (const kind of ["preview", "previewPrompt"]) {
                    expect((await onTheWire(() => job(kind, chaId))).terminal).toMatchObject({ type: "done" });
                }
            },
        ],
    ];
    it.each(uses)("is sent again each interval while %s", async (_, use) => {
        const world = await setUp();
        const first = await sendAndWarm(world.chaId, "rain");
        expect(first).toMatchObject({ key: `fake-${world.key}`, model: "model" });
        expect(first.texts).toEqual(Object.values(TEXT).filter((text) => text !== TEXT.summary && text !== TEXT.reply));
        await use(world);
        expect((await warmsWithin(WARM_WAIT_MS)).map(seen)).toEqual([first]);
    });

    it("is sent again after Structured Memory recorded the exchange", async () => {
        const { chaId } = await setUp();
        await memorySettings({ cadence: "everyTurn", windowTurns: 1 });
        answerWith(recorded("The storm"));
        await send(chaId);
        await send(chaId, "And then?");
        await onTheWire(() => server.context.memoryTasks!.drain());
        const { events } = runnerStore.memory.readContents(chaId, "k")!;
        expect(events.map(({ title }) => title)).toContain("The storm");
        expect(await warmsWithin(WARM_WAIT_MS)).toHaveLength(1);
    });

    it("is sent again after a HypaV3 task summarized the exchange", async () => {
        const { chaId } = await setUpHypaV3();
        await memorySettings({}, { maxChatsPerSummary: 2 });
        answerWith("Another summary.");
        await send(chaId);
        await onTheWire(() => server.context.memoryTasks!.drain());
        const { summaries } = (await readChat(chaId)).data.hypaV3Data;
        expect(summaries.map(({ text }: any) => text)).toEqual(
            expect.arrayContaining([TEXT.summary, "Another summary."]),
        );
        expect(await warmsWithin(WARM_WAIT_MS)).toHaveLength(1);
    });

    it("is sent again after a script of the card wrote the chat's note with the reply", async () => {
        const { chaId } = await setUp();
        const triggerscript = [trig("output", [ef("v2SetAuthorNote", v("By the script"))])];
        await write("characters", (data) => ({ ...data, triggerscript }), chaId);
        await send(chaId);
        expect((await readChat(chaId)).data.note).toBe("By the script");
        expect(await warmsWithin(WARM_WAIT_MS)).toHaveLength(1);
    });

    it("is sent again after the current card changed while the chat stays with an earlier version", async () => {
        const world = await setUp();
        const { data } = await readRecord("characters", world.chaId);
        const version = { id: `${world.chaId}-v1`, label: "v1", createdAt: 1 };
        setCharacterVersions(server.savePath, world.chaId, [{ ...version, characterVersion: "1" }]);
        const saved = await batch({
            ops: [
                {
                    kind: "characterVersions",
                    id: version.id,
                    baseRevision: null,
                    data: { ...version, characterId: world.chaId, card: extractCardSnapshot(data) },
                },
            ],
        });
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        await setMeta({ characterVersionId: version.id })(world);
        const first = await sendAndWarm(world.chaId);
        expect(first.texts).toContain(TEXT.lore);
        await deleteLore(world);
        expect((await warmsWithin(WARM_WAIT_MS)).map(seen)).toEqual([first]);
    });
});
