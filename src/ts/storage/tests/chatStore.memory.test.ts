import { deferred } from "./fakeResourceServer";
import { expectNoChatWork } from "./expectNoChatWork";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { sealHypaV3Data } from "../../../../shared/structuredMemory.ts";
import { setupChatStoreTests, boot, clone, ids, texts, type ServerHolder } from "./chatStoreHarness";

// The chat mutation module (`chatStore.svelte.ts`) on a fresh module graph per test, against the real
// server store in memory. Covers chat memory modes, cited message deletion, and Structured Memory
// projection installation.

const serverHolder = vi.hoisted<ServerHolder>(() => ({ current: null }));

vi.mock("../serverAuth", async () =>
    (await import("./chatStoreDependencyMocks")).createChatStoreAuthMock(serverHolder),
);
vi.mock("../../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());
vi.mock("../../alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

setupChatStoreTests(serverHolder);

describe("deleting cited messages", () => {
    it("removes cited messages from the captured chat after selection changes during the coverage read", async () => {
        const { server, chat, ref, selection, take, commit } = await boot();
        const branch = { chaId: "c", chatId: "j" };
        chat.createChat("c", { ...clone(chat.findChat(ref)), id: "j", name: "Branch" });
        commit();
        selection.selectCharacter("c");
        chat.selectChat("c", "k");
        const { settings } = await import("../settingsViews.svelte");
        settings.ui.memoryAlgorithmType = "structuredMemory";

        const reading = deferred<void>();
        const coverage = deferred<Response>();
        const question = deferred<void>();
        const decision = deferred<boolean>();
        const { alertConfirm } = await import("../../alert");
        vi.mocked(alertConfirm)
            .mockReset()
            .mockImplementation(() => {
                question.resolve();
                return decision.promise;
            });
        const fetch = server.fetch.bind(server);
        vi.spyOn(server, "fetch").mockImplementation((path, init) => {
            if (path.includes("/coverage")) {
                reading.resolve();
                return coverage.promise;
            }
            return fetch(path, init);
        });

        chat.removeMessages(ref, ["a"]);
        await reading.promise;
        chat.selectChat("c", "j");
        coverage.resolve(
            Response.json({
                revision: "memory-revision",
                next: null,
                runs: [],
                events: [{ id: "e", status: "active", messageIds: ["a"] }],
            }),
        );
        await question.promise;
        expect(ids(chat.findChat(ref))).toEqual(["a", "b", "c"]);
        expect(ids(chat.findChat(branch))).toEqual(["a", "b", "c"]);
        expect(take().groups).toEqual([]);
        decision.resolve(true);
        await vi.dynamicImportSettled();

        expect(ids(chat.findChat(ref))).toEqual(["b", "c"]);
        expect(ids(chat.findChat(branch))).toEqual(["a", "b", "c"]);
        const { work } = commit();
        expect(work.groups.map(({ characterId, chatId, ops }) => ({ characterId, chatId, ops }))).toEqual([
            { characterId: "c", chatId: "k", ops: [{ op: "remove", ids: ["a"], retract: true }] },
        ]);
        expect(server.texts("c", "k")).toEqual(["B", "C"]);
        expect(server.texts("c", "j")).toEqual(["A", "B", "C"]);
    });

    async function pendingRemoval() {
        const fixture = await boot();
        const { server, chat, ref } = fixture;
        const { settings } = await import("../settingsViews.svelte");
        settings.ui.memoryAlgorithmType = "structuredMemory";
        const { alertConfirm } = await import("../../alert");
        const fetch = server.fetch.bind(server);
        vi.spyOn(server, "fetch").mockImplementation((path, init) =>
            path.includes("/coverage")
                ? Promise.resolve(
                      Response.json({
                          revision: "memory-revision",
                          next: null,
                          runs: [],
                          events: [{ id: "e", status: "active", messageIds: ["c"] }],
                      }),
                  )
                : fetch(path, init),
        );
        const question = deferred<void>();
        const decision = deferred<boolean>();
        vi.mocked(alertConfirm).mockImplementationOnce(() => {
            question.resolve();
            return decision.promise;
        });
        chat.removeMessages(ref, ["b", "c"]);
        await question.promise;
        expect(chat.hasChatPin(ref)).toBe(true);
        return { ...fixture, decision };
    }

    it("removes every confirmed id when a jump moves one outside the held rows", async () => {
        const { server, chat, ref, commit, decision } = await pendingRemoval();
        const removed = deferred<readonly string[]>();
        onTestFinished(
            chat.onMessagesRemoved((removal) => {
                if ("ids" in removal) removed.resolve(removal.ids);
            }),
        );
        expect(await chat.loadChatWindow(ref, { startIndex: 0, limit: 2 })).toBe(true);
        expect(ids(chat.findChat(ref))).toEqual(["a", "b"]);
        decision.resolve(true);
        expect(await removed.promise).toEqual(["b", "c"]);
        expect(commit().work.groups[0].ops).toEqual([{ op: "remove", ids: ["b", "c"], retract: true }]);
        expect(server.texts("c", "k")).toEqual(["A"]);
    });

    it("ignores a confirmation when a replacement chat reuses the same message ids", async () => {
        const { server, chat, ref, decision } = await pendingRemoval();
        const replacement = server.chat("c", "k")!;
        replacement.data.message[1].data = "New owner's message";
        chat.assembleChats([{ chaId: "c" }], [replacement], [server.order("c")!]);
        decision.resolve(true);
        await vi.dynamicImportSettled();

        expect(texts(chat.findChat(ref))).toEqual(["A", "New owner's message", "C"]);
        expectNoChatWork(chat);
    });

    it("refuses the entire confirmed deletion if one message became locked during the prompt", async () => {
        const { chat, ref, decision } = await pendingRemoval();
        const { alertError } = await import("../../alert");
        const { language } = await import("src/lang");
        vi.mocked(alertError).mockClear();
        chat.noteRemoteStreaming([
            { characterId: "c", id: "k", streaming: [{ messageId: "c", generationId: "g", seq: 0 }] },
        ]);
        decision.resolve(true);
        await vi.dynamicImportSettled();

        expect(ids(chat.findChat(ref))).toEqual(["a", "b", "c"]);
        expectNoChatWork(chat);
        expect(alertError).toHaveBeenCalledExactlyOnceWith(language.chatGenerating);
        expect(chat.hasChatPin(ref)).toBe(false);
    });

    it("asks before deleting cited messages, preserves a declined delete, and deletes unmarked when coverage fails", async () => {
        for (const answer of ["confirmed", "declined", "failed read"] as const) {
            const { server, chat, ref, take } = await boot();
            const { settings } = await import("../settingsViews.svelte");
            settings.ui.memoryAlgorithmType = "structuredMemory";
            const { alertConfirm } = await import("../../alert");
            const confirm = vi.mocked(alertConfirm).mockReset();
            const question = deferred<void>();
            const decision = deferred<boolean>();
            confirm.mockImplementation(() => {
                question.resolve();
                return decision.promise;
            });
            const fetch = server.fetch.bind(server);
            vi.spyOn(server, "fetch").mockImplementation((path, init) =>
                path.includes("/coverage")
                    ? Promise.resolve(
                          new Response(
                              JSON.stringify(
                                  answer === "failed read"
                                      ? { error: "Offline" }
                                      : {
                                            revision: "memory-revision",
                                            next: null,
                                            runs: [],
                                            events: [
                                                { id: "e", status: "active", messageIds: ["a"] },
                                                { id: "retired", status: "retracted", messageIds: ["a"] },
                                            ],
                                        },
                              ),
                              { status: answer === "failed read" ? 503 : 200 },
                          ),
                      )
                    : fetch(path, init),
            );
            const removed = deferred<void>();
            onTestFinished(chat.onMessagesRemoved(() => removed.resolve()));
            expect(chat.removeMessages(ref, ["a"])).toBeUndefined();
            expect(ids(chat.findChat(ref))).toEqual(["a", "b", "c"]);
            if (answer !== "failed read") {
                await question.promise;
                const { language } = await import("src/lang");
                expect(confirm).toHaveBeenCalledExactlyOnceWith(language.structuredMemory.removeRetracts(1));
                expect(take().groups).toEqual([]);
                decision.resolve(answer === "confirmed");
            }
            if (answer === "declined") await vi.dynamicImportSettled();
            else await removed.promise;
            expect(ids(chat.findChat(ref)), answer).toEqual(answer === "declined" ? ["a", "b", "c"] : ["b", "c"]);
            expect(
                take().groups.map(({ ops }) => ops),
                answer,
            ).toEqual(
                answer === "declined"
                    ? []
                    : [
                          [
                              {
                                  op: "remove",
                                  ids: ["a"],
                                  ...(answer === "confirmed" ? { retract: true } : {}),
                              },
                          ],
                      ],
            );
            if (answer === "failed read") expect(confirm).not.toHaveBeenCalled();
        }
    });

    it("keeps removals and locked-message errors synchronous for other memory algorithms", async () => {
        for (const algorithm of [undefined, "supaMemory"] as const) {
            const { server, chat, ref, take } = await boot();
            const { settings } = await import("../settingsViews.svelte");
            settings.ui.memoryAlgorithmType = algorithm;
            const { alertConfirm } = await import("../../alert");
            vi.mocked(alertConfirm).mockClear();
            const fetch = vi.spyOn(server, "fetch");
            chat.applyServerGeneration(ref, { jobId: "J", messageId: "a", generationId: "g", text: "partial", seq: 0 });
            expect(() => chat.removeMessages(ref, ["a"]), String(algorithm)).toThrow(/being generated/);
            expect(chat.removeMessages(ref, ["b"]), String(algorithm)).toBeUndefined();
            expect(ids(chat.findChat(ref)), String(algorithm)).toEqual(["a", "c"]);
            expect(take().groups[0].ops).toEqual([{ op: "remove", ids: ["b"] }]);
            expect(fetch).not.toHaveBeenCalled();
            expect(alertConfirm).not.toHaveBeenCalled();
            chat.endServerJob("J");
        }
    });
});

describe("Structured Memory projections in the chat mirror", () => {
    const plainMemory = (text = "Projected event") => ({ summaries: [{ text, chatMemos: ["a"], isImportant: false }] });
    async function projectedBoot() {
        const b = await boot();
        const { settings } = await import("../settingsViews.svelte");
        const { alertToast } = await import("../../alert");
        const toast = vi.mocked(alertToast).mockClear();
        settings.ui.memoryAlgorithmType = "structuredMemory";
        const projection = sealHypaV3Data(plainMemory());
        const install = (value = projection) =>
            b.chat.acceptRemoteChat({
                ...b.server.chat("c", "k")!,
                data: { ...b.server.chat("c", "k")!.data, hypaV3Data: value },
            });
        install();
        expect(b.chat.findChat(b.ref)!.hypaV3Data).toEqual(projection);
        return { ...b, settings, toast, projection, install };
    }

    it("keeps the read projection in the mirror and baseline while excluding it from replacements and journal snapshots", async () => {
        const { chat, ref, server, projection, commit } = await projectedBoot();
        const baseline = chat.captureChatBaseline(ref)!;
        expect(baseline.chat.hypaV3Data).toEqual(projection);
        chat.replaceChat(ref, { ...clone(chat.findChat(ref)!), note: "Replacement note" });
        expect(chat.findChat(ref)!.hypaV3Data).toEqual(projection);
        const journal = chat.chatJournal.project({ scope: "chat", target: "c\u0000k" });
        expect(JSON.stringify(journal)).toContain("Replacement note");
        expect(JSON.stringify(journal)).not.toContain("hypaV3Data");
        const { work } = commit();
        expect(work.groups[0].ops[0]).toMatchObject({ op: "replace", chat: { note: "Replacement note" } });
        expect(JSON.stringify(chat.chatWorkBody(work))).not.toContain("hypaV3Data");
        expect(server.chat("c", "k")!.data).not.toHaveProperty("hypaV3Data");
    });

    it("silently keeps intact and older projections, but refuses plugin edits with one toast per chat while applying the other fields", async () => {
        const { chat, ref, projection, install, toast, commit, server } = await projectedBoot();
        const baseline = chat.captureChatBaseline(ref)!;
        const invalid = { ...baseline.chat, name: 42, hypaV3Data: plainMemory("Refused with the rest of the chat") };
        expect(() => chat.applyChatResult(baseline, invalid as never)).toThrow(/chat.name/);
        chat.applyChatResult(baseline, clone(baseline.chat));
        expectNoChatWork(chat);
        expect(console.warn).not.toHaveBeenCalled();
        expect(toast).not.toHaveBeenCalled();
        const fresh = sealHypaV3Data(plainMemory("Newly recorded event"));
        install(fresh);
        chat.applyChatResult(chat.captureChatBaseline(ref)!, { ...clone(baseline.chat), note: "Plugin's older read" });
        expect(chat.findChat(ref)!.hypaV3Data).toEqual(fresh);
        expect(console.warn).not.toHaveBeenCalled();
        expect(toast).not.toHaveBeenCalled();
        commit();
        for (const hypaV3Data of [
            { ...clone(projection), categories: [{ id: "plugin", name: "Changed category" }] },
            plainMemory("Unsealed replacement"),
        ]) {
            const base = chat.captureChatBaseline(ref)!;
            const result = clone(base.chat);
            result.hypaV3Data = hypaV3Data;
            result.note = "Plugin note";
            result.message[1].data = "Plugin message";
            chat.applyChatResult(base, result);
            expect(chat.findChat(ref)).toMatchObject({ note: "Plugin note", hypaV3Data: fresh });
            expect(chat.findChat(ref)!.message[1].data).toBe("Plugin message");
            commit();
        }
        expect(console.warn).toHaveBeenCalledTimes(2);
        expect(toast).toHaveBeenCalledTimes(1);
        const { language } = await import("../../../lang");
        expect(toast).toHaveBeenCalledWith(language.structuredMemory.projectionWriteRefused);
        expect(server.chat("c", "k")!.data).not.toHaveProperty("hypaV3Data");
        const other = chat.createChat("c", { ...clone(chat.findChat(ref)!), id: "other" });
        commit();
        const remote = server.chat("c", other.id!)!;
        chat.acceptRemoteChat({ ...remote, data: { ...remote.data, hypaV3Data: projection } });
        const input = clone(chat.withChatsCopy({ chaId: "c" }).chats);
        input[1].hypaV3Data = plainMemory("Plugin changed second chat");
        input[1].note = "Second note";
        chat.reconcileCharacterChats("c", input, 0);
        expect(chat.findChat({ chaId: "c", chatId: other.id! })).toMatchObject({
            hypaV3Data: projection,
            note: "Second note",
        });
        expect(toast).toHaveBeenCalledTimes(2);
        expect(console.warn).toHaveBeenCalledTimes(3);
    });

    it("returns only refused unsealed recovery memory without a plugin toast, while ordinary writes still notify", async () => {
        const { chat, ref, projection, toast, commit, server } = await projectedBoot();
        const memory = plainMemory("Recovered memory");
        expect(chat.setChatMeta(ref, { note: "Recovered note", hypaV3Data: memory }, [], "recovery")).toEqual(memory);
        expect(chat.setChatMeta(ref, { hypaV3Data: memory }, [], "recovery")).toEqual(memory);
        for (const sealed of [
            sealHypaV3Data(plainMemory("Another intact projection")),
            { ...clone(projection), summaries: plainMemory("Changed sealed projection").summaries },
        ]) {
            expect(chat.setChatMeta(ref, { hypaV3Data: sealed }, [], "recovery")).toBeUndefined();
        }
        expect(chat.findChat(ref)).toMatchObject({ note: "Recovered note", hypaV3Data: projection });
        expect(toast).not.toHaveBeenCalled();
        commit();
        expect(server.chat("c", "k")!.data.note).toBe("Recovered note");
        expect(server.chat("c", "k")!.data).not.toHaveProperty("hypaV3Data");

        expect(chat.setChatMeta(ref, { hypaV3Data: memory })).toBeUndefined();
        const { language } = await import("../../../lang");
        expect(toast).toHaveBeenCalledExactlyOnceWith(language.structuredMemory.projectionWriteRefused);
    });

    it("drops carried projections from creates and character installs, notices changed seals, and preserves real new memory", async () => {
        const { chat, ref, projection, toast, server, commit } = await projectedBoot();
        for (const install of [false, true]) {
            const intactId = install ? "installed-intact" : "created-intact";
            const changedId = install ? "installed-changed" : "created-changed";
            const realId = install ? "installed-real" : "created-real";
            const base = chat.captureChatBaseline(ref).chat;
            const copies = [
                { ...base, id: intactId, hypaV3Data: projection },
                {
                    ...base,
                    id: changedId,
                    hypaV3Data: { ...projection, summaries: plainMemory("Changed seal").summaries },
                },
                { ...base, id: realId, hypaV3Data: plainMemory("Real new memory") },
            ];
            if (install)
                chat.installCharacterChats("c", [...clone(chat.withChatsCopy({ chaId: "c" }).chats), ...copies], {});
            else for (const copy of copies) chat.createChat("c", copy);
            for (const id of [intactId, changedId]) {
                expect(chat.findChat({ chaId: "c", chatId: id })).not.toHaveProperty("hypaV3Data");
                const journal = chat.chatJournal.project({ scope: "chat", target: `c\u0000${id}` });
                expect(JSON.stringify(journal)).toContain(id);
                expect(JSON.stringify(journal)).not.toContain("hypaV3Data");
            }
            expect(chat.findChat({ chaId: "c", chatId: realId })!.hypaV3Data).toEqual(plainMemory("Real new memory"));
            const { work } = commit();
            for (const id of [intactId, changedId]) {
                const group = work.groups.find((group) => group.chatId === id)!;
                expect(group.ops[0].op).toBe("create");
                expect(JSON.stringify(group.ops)).not.toContain("hypaV3Data");
                expect(server.chat("c", id)!.data).not.toHaveProperty("hypaV3Data");
            }
            expect(server.chat("c", realId)!.data.hypaV3Data).toEqual(plainMemory("Real new memory"));
            expect(toast).toHaveBeenCalledTimes(install ? 2 : 1);
            expect(console.warn).toHaveBeenCalledTimes(install ? 2 : 1);
        }
    });

    it("allows real HypaV3 writes after an algorithm change and on chats that already own summaries", async () => {
        const { chat, ref, settings, toast, commit, server } = await projectedBoot();
        settings.ui.memoryAlgorithmType = "hypaMemoryV3";
        const real = plainMemory("Real replacement");
        const baseline = chat.captureChatBaseline(ref)!;
        chat.applyChatResult(baseline, { ...clone(baseline.chat), hypaV3Data: real });
        expect(chat.findChat(ref)!.hypaV3Data).toEqual(real);
        commit();
        expect(server.chat("c", "k")!.data.hypaV3Data).toEqual(real);
        settings.ui.memoryAlgorithmType = "structuredMemory";
        chat.setChatMeta(ref, { hypaV3Data: plainMemory("Owned HypaV3 edit") });
        commit();
        expect(server.chat("c", "k")!.data.hypaV3Data).toEqual(plainMemory("Owned HypaV3 edit"));
        expect(toast).not.toHaveBeenCalled();
        expect(console.warn).not.toHaveBeenCalled();
    });

    it("keeps projections through stored job copies and whole metadata patches until a whole read or owning value replaces them", async () => {
        const { chat, ref, projection, install, server } = await projectedBoot();
        for (const mode of ["copy", "patch"] as const) {
            for (const value of [
                undefined,
                { summaries: [] },
                plainMemory("Real job memory"),
                sealHypaV3Data(plainMemory("New projection")),
                sealHypaV3Data({ summaries: [] }),
            ]) {
                install();
                const baseRevision = chat.heldChatRevision(ref)!;
                server.chatBatch([
                    { characterId: "c", chatId: "k", baseRevision, ops: [{ op: "meta", set: { note: "Job note" } }] },
                ]);
                const remote = server.chat("c", "k")!;
                const data = { ...remote.data, ...(value === undefined ? {} : { hypaV3Data: value }) };
                if (mode === "copy") expect(chat.hydrateChat({ ...remote, data })).toBe(true);
                else {
                    const { message: _message, ...meta } = data;
                    expect(
                        chat.hydrateChatPatch({
                            characterId: "c",
                            id: "k",
                            baseRevision,
                            revision: remote.revision,
                            count: data.message.length,
                            meta,
                        }),
                    ).toBe("applied");
                }
                expect(chat.findChat(ref)!.note).toBe("Job note");
                expect(chat.findChat(ref)!.hypaV3Data).toEqual(
                    value && ("structuredMemoryProjection" in value || value.summaries.length > 0) ? value : projection,
                );
            }
        }
        install();
        chat.acceptRemoteChat(server.chat("c", "k")!);
        expect(chat.findChat(ref)).not.toHaveProperty("hypaV3Data");
    });
});

describe("projection refresh installation", () => {
    it("refuses stale captures, older tokens and another incarnation while preserving real memory", async () => {
        const { chat, ref, server } = await boot();
        const { settings } = await import("../settingsViews.svelte");
        settings.ui.memoryAlgorithmType = "structuredMemory";
        const remote = server.chat("c", "k")!;
        const [epoch, seq] = remote.revision.split(":");
        const projection = (revision: number, chatSeq = seq, chatEpoch = epoch) =>
            sealHypaV3Data(
                { summaries: [{ text: `Revision ${revision}`, chatMemos: ["a"], isImportant: false }] },
                `${chatEpoch}:${chatSeq}:${revision}`,
            );
        const installWhole = () =>
            chat.acceptRemoteChat({ ...remote, data: { ...clone(remote.data), hypaV3Data: projection(2) } });
        installWhole();
        for (const bad of [
            projection(1),
            projection(2),
            projection(3, String(Number(seq) + 1)),
            projection(3, seq, "00000000-0000-4000-8000-000000000000"),
            { ...projection(3), structuredMemoryRevision: `${epoch}:${seq}:4` },
        ]) {
            expect(chat.installChatProjection(ref, chat.chatProjectionState(ref)!, bad)).toBe(false);
            expect(chat.findChat(ref)!.hypaV3Data).toEqual(projection(2));
        }
        const pending = chat.chatProjectionState(ref)!;
        expect(chat.installChatProjection(ref, pending, projection(3))).toBe(true);
        expect(chat.installChatProjection(ref, pending, null)).toBe(false);
        expect(chat.installChatProjection(ref, pending, projection(4))).toBe(false);
        expect(chat.findChat(ref)!.hypaV3Data).toEqual(projection(3));
        // Each public whole install invalidates the captured object even when it keeps the same seal.
        for (const replace of [
            () => installWhole(),
            () => chat.replaceChat(ref, clone(chat.findChat(ref)!)),
            () => chat.installCharacterChats("c", [clone(chat.captureChatBaseline(ref).chat)], { firstMsgIndex: -1 }),
        ]) {
            installWhole();
            const state = chat.chatProjectionState(ref)!;
            replace();
            const held = clone(chat.findChat(ref)!).hypaV3Data;
            expect(chat.installChatProjection(ref, state, projection(9))).toBe(false);
            expect(chat.installChatProjection(ref, state, null)).toBe(false);
            expect(chat.findChat(ref)!.hypaV3Data).toEqual(held);
        }
        // The save loop's whole-read installation also invalidates a captured refresh.
        installWhole();
        const beforeLoad = chat.chatProjectionState(ref)!;
        const newerChat = {
            ...remote,
            revision: `${epoch}:${seq}:20`,
            data: { ...clone(remote.data), note: "Whole read" },
        };
        chat.noteRemoteChat(ref, newerChat.revision);
        expect(chat.finishIdleChatRefresh(newerChat)).toBe(true);
        expect(chat.installChatProjection(ref, beforeLoad, projection(9))).toBe(false);
        expect(chat.findChat(ref)!.note).toBe("Whole read");
        const real = { summaries: [{ text: "Real HypaV3", chatMemos: [], isImportant: true }] };
        chat.acceptRemoteChat({ ...remote, data: { ...clone(remote.data), hypaV3Data: real } });
        const owned = chat.chatProjectionState(ref)!;
        expect(chat.installChatProjection(ref, owned, null)).toBe(false);
        expect(chat.installChatProjection(ref, owned, projection(10))).toBe(false);
        expect(chat.findChat(ref)!.hypaV3Data).toEqual(real);
    });

    it("installs without moving chat versions, dirtying a queued create journal or leaking projections into outgoing work", async () => {
        const { chat, ref, server, take, apply, ack } = await boot();
        const { settings } = await import("../settingsViews.svelte");
        settings.ui.memoryAlgorithmType = "structuredMemory";
        const projection = sealHypaV3Data(
            { summaries: [{ text: "Fresh event", chatMemos: ["a"], isImportant: false }] },
            server.chat("c", "k")!.revision,
        );
        const versions = () => [
            chat.captureChatBaseline(ref).version,
            chat.chatSaveVersion(ref),
            chat.chatInstallVersion(ref),
        ];
        const before = versions();
        expect(chat.installChatProjection(ref, chat.chatProjectionState(ref)!, projection)).toBe(true);
        expect(chat.findChat(ref)!.hypaV3Data).toEqual(projection);
        expect(versions()).toEqual(before);
        expectNoChatWork(chat);
        chat.replaceChat(ref, { ...clone(chat.findChat(ref)!), note: "Write after refresh" });
        expect(JSON.stringify(chat.chatJournal.project({ scope: "chat", target: "c\u0000k" }))).not.toContain(
            "hypaV3Data",
        );
        const replaced = take();
        expect(JSON.stringify(chat.chatWorkBody(replaced))).not.toContain("hypaV3Data");
        const result = apply(replaced);
        ack(replaced, result);
        // A create can be queued while a read discovers its server revision, before its acknowledgement.
        const createdChat = chat.createChat("c", { ...clone(chat.findChat(ref)!), id: "new" });
        const newRef = { chaId: "c", chatId: createdChat.id! };
        const create = take();
        const created = apply(create);
        chat.requeueChatWork(create);
        const row = server.chat("c", newRef.chatId)!;
        chat.seedChats([server.chat("c", "k")!, row], []);
        const key = { scope: "chat" as const, target: `c\u0000${newRef.chatId}` };
        const journal = chat.chatJournal.project(key);
        const changed = vi.fn();
        chat.chatJournal.setListener(changed);
        changed.mockClear();
        const version = chat.captureChatBaseline(newRef).version;
        try {
            const sealed = sealHypaV3Data({ summaries: [] }, row.revision);
            expect(chat.installChatProjection(newRef, chat.chatProjectionState(newRef)!, sealed)).toBe(true);
            expect(chat.captureChatBaseline(newRef).version).toBe(version);
            expect(changed).not.toHaveBeenCalled();
            expect(chat.chatJournal.project(key)).toEqual(journal);
            const queued = take();
            expect(JSON.stringify(chat.chatWorkBody(queued))).not.toContain("hypaV3Data");
            ack(queued, created);
        } finally {
            chat.chatJournal.setListener(null);
        }
    });
});

describe("chat memory modes", () => {
    const summary = (text: string) => ({ summaries: [{ text, chatMemos: ["a"], isImportant: false }] });

    it("installs projections only for Structured chats despite the opposing global algorithm", async () => {
        const { chat, ref, server, commit } = await boot();
        const { settings } = await import("../settingsViews.svelte");
        Object.assign(settings.memoryTranslateMedia, {
            hypaV3: true,
            hypav2: false,
            hanuraiEnable: false,
            supaModelType: "none",
        });
        chat.setChatMeta(ref, { memoryMode: "structuredMemory" });
        commit();
        settings.ui.memoryAlgorithmType = "hypaV3";
        const projection = sealHypaV3Data(summary("Structured event"), server.chat("c", "k")!.revision);
        expect(chat.installChatProjection(ref, chat.chatProjectionState(ref)!, projection)).toBe(true);
        expect(chat.findChat(ref)!.hypaV3Data).toEqual(projection);
        chat.setChatMeta(ref, { memoryMode: "hypaV3" });
        commit();
        settings.ui.memoryAlgorithmType = "structuredMemory";
        const newer = sealHypaV3Data(summary("Must stay dormant"), server.chat("c", "k")!.revision);
        expect(chat.installChatProjection(ref, chat.chatProjectionState(ref)!, newer)).toBe(false);
        expect(chat.findChat(ref)!.hypaV3Data).toEqual(projection);
    });

    it.each(["metadata", "plugin whole-chat diff"])(
        "%s protects held memory by the mode the write leaves",
        async (writer) => {
            const { chat, ref, server, commit } = await boot();
            const { settings } = await import("../settingsViews.svelte");
            Object.assign(settings.memoryTranslateMedia, {
                hypaV3: true,
                hypav2: false,
                hanuraiEnable: false,
                supaModelType: "none",
            });
            const { alertToast } = await import("../../alert");
            const projection = sealHypaV3Data(summary("Held Structured event"));
            const incoming = summary("New HypaV3 summary");
            for (const mode of ["structuredMemory", "hypaV3"] as const) {
                const opposite = mode === "structuredMemory" ? "hypaV3" : "structuredMemory";
                settings.ui.memoryAlgorithmType = opposite;
                // Install a server copy with a held projection, then change mode and memory in one write.
                chat.acceptRemoteChat({
                    ...server.chat("c", "k")!,
                    data: { ...server.chat("c", "k")!.data, memoryMode: opposite, hypaV3Data: projection },
                });
                vi.mocked(alertToast).mockClear();
                const patch = { memoryMode: mode, hypaV3Data: incoming, note: `Written by ${writer}` };
                if (writer === "metadata") chat.setChatMeta(ref, patch);
                else {
                    const baseline = chat.captureChatBaseline(ref);
                    chat.applyChatResult(baseline, { ...clone(baseline.chat), ...patch });
                }
                expect(chat.findChat(ref)).toMatchObject({
                    memoryMode: mode,
                    note: patch.note,
                    hypaV3Data: mode === "structuredMemory" ? projection : incoming,
                });
                const { work } = commit();
                expect(work.groups[0].ops).toEqual([
                    {
                        op: "meta",
                        set: {
                            memoryMode: mode,
                            ...(mode === "hypaV3" ? { hypaV3Data: incoming } : {}),
                            // The second write leaves the note as already stored.
                            ...(mode === "structuredMemory" ? { note: patch.note } : {}),
                        },
                        unset: [],
                    },
                ]);
                expect(vi.mocked(alertToast)).toHaveBeenCalledTimes(mode === "structuredMemory" ? 1 : 0);
                if (mode === "hypaV3") expect(server.chat("c", "k")!.data.hypaV3Data).toEqual(incoming);
                else expect(server.chat("c", "k")!.data).not.toHaveProperty("hypaV3Data");
            }
        },
    );

    it("asks before removing cited messages only in a Structured-mode chat", async () => {
        const { chat, ref, server, commit, take } = await boot();
        const { settings } = await import("../settingsViews.svelte");
        Object.assign(settings.memoryTranslateMedia, {
            hypaV3: true,
            hypav2: false,
            hanuraiEnable: false,
            supaModelType: "none",
        });
        const { alertConfirm } = await import("../../alert");
        const { language } = await import("src/lang");
        chat.setChatMeta(ref, { memoryMode: "structuredMemory" });
        commit();
        settings.ui.memoryAlgorithmType = "hypaV3";
        let decide!: (answer: boolean) => void;
        const answer = new Promise<boolean>((resolve) => {
            decide = resolve;
        });
        const confirm = vi
            .mocked(alertConfirm)
            .mockReset()
            .mockImplementation(() => {
                return answer;
            });
        const fetch = server.fetch.bind(server);
        const requests = vi.spyOn(server, "fetch").mockImplementation((path, init) =>
            path.includes("/coverage")
                ? Promise.resolve(
                      Response.json({
                          revision: "memory-revision",
                          next: null,
                          runs: [],
                          events: [{ id: "event", status: "active", messageIds: ["a"] }],
                      }),
                  )
                : fetch(path, init),
        );
        chat.removeMessages(ref, ["a"]);
        await vi.dynamicImportSettled();
        expect(confirm).toHaveBeenCalledExactlyOnceWith(language.structuredMemory.removeRetracts(1));
        expect(ids(chat.findChat(ref))).toEqual(["a", "b", "c"]);
        expect(take().groups).toEqual([]);
        decide(false);
        await vi.dynamicImportSettled();
        expect(ids(chat.findChat(ref))).toEqual(["a", "b", "c"]);
        chat.setChatMeta(ref, { memoryMode: "hypaV3" });
        commit();
        settings.ui.memoryAlgorithmType = "structuredMemory";
        requests.mockClear();
        confirm.mockClear();
        chat.removeMessages(ref, ["a"]);
        expect(ids(chat.findChat(ref))).toEqual(["b", "c"]);
        expect(take().groups[0].ops).toEqual([{ op: "remove", ids: ["a"] }]);
        expect(requests).not.toHaveBeenCalled();
        expect(confirm).not.toHaveBeenCalled();
    });
});
