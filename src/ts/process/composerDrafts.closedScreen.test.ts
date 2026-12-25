import { IDBDatabase } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerRecovery, ComposerValue } from "../storage/draftJournal";
import { installFlatDatabaseWithChats } from "../storage/tests/installFlatDatabase";
import { acceptRemoteChat, forgetCharacter, seedChats } from "../storage/chatStore.svelte";
import { createComposer, restoreComposerDraft } from "./composerDrafts.svelte";
import * as chatStore from "../storage/chatStore.svelte";
import * as draftJournals from "../storage/draftJournal";
import * as resourceSync from "../storage/resourceSync.svelte";
import { recoveryDrafts } from "../storage/recoveryDrafts.svelte";
import {
    a,
    b,
    checks,
    closeJournal,
    composer,
    drive,
    factory,
    fillJournal,
    HOUR,
    journal,
    ref,
    row,
    screen,
    settle,
    snapshot,
    startJournal,
    T0,
    withoutStorage,
} from "./tests/composerDraftsHarness";

describe("durable composers", () => {
    let now: number;
    beforeEach(async () => {
        now = T0;
        await startJournal(() => now);
    });
    afterEach(closeJournal);

    describe("unsent text after the chat screen closes", () => {
        const typed = { input: "main", draft: "draft", translate: "translation", files: ["attachment"] };
        const boxes = (value: ReturnType<typeof createComposer>) => ({ ...snapshot(value), draft: value.draft });
        /** The chat screen opens on a chat: `DefaultChatScreen.svelte` makes both calls for it. */
        async function open(value: ReturnType<typeof createComposer>, key: string) {
            value.switchTo(key);
            return drive(value.restore(key, checks));
        }

        it.each(["is off", "skips every write", "dropped the rows for their age"])(
            "comes back in every chat when the journal %s",
            async (reason) => {
                if (reason === "is off") withoutStorage();
                if (reason === "skips every write") await drive(fillJournal(factory));
                const closed = composer();
                closed.switchTo(a);
                Object.assign(closed, typed);
                closed.switchTo(b);
                closed.input = "another chat";
                await drive(closed.flush());
                if (reason === "dropped the rows for their age") now = T0 + 48 * HOUR;
                closed.destroy();
                await settle();

                const reopened = composer();
                await open(reopened, b);
                expect(boxes(reopened)).toEqual({ input: "another chat", draft: "", translate: "", files: [] });
                await open(reopened, a);
                expect(boxes(reopened)).toEqual(typed);
                // Closed again at once, before anything of it could be written.
                reopened.destroy();
                const last = composer();
                await open(last, a);
                expect(boxes(last)).toEqual(typed);
                // Read back, then cleared: nothing is left to come back.
                Object.assign(last, { input: "", draft: "", translate: "", files: [] });
                last.destroy();
                await settle();
                const cleared = composer();
                await open(cleared, a);
                expect(boxes(cleared)).toEqual({ input: "", draft: "", translate: "", files: [] });
            },
        );

        /** The number of unload warnings held through this module from here on. */
        function countHolds() {
            let held = 0;
            vi.spyOn(resourceSync, "holdUnloadWarning").mockImplementation(() => {
                held++;
                return () => void held--;
            });
            return () => held;
        }

        it.each([
            ["is off", "cleared after its return"],
            ["fails the write", "stored by the next screen"],
            ["dropped the row for its age", "stored by the next screen"],
            ["fails the write", "gone with its chat"],
        ])("holds the unload warning when the journal %s, until the text is %s", async (reason, end) => {
            if (reason === "is off") withoutStorage();
            const put = vi.spyOn(journal, "putComposer");
            if (reason === "fails the write") put.mockResolvedValue("failed");
            const held = countHolds();
            const closed = composer();
            closed.switchTo(a);
            closed.input = "only copy";
            await drive(closed.flush());
            if (reason === "dropped the row for its age") now = T0 + 48 * HOUR;
            closed.destroy();
            await settle();
            expect(held()).toBe(1);

            if (end === "gone with its chat") {
                forgetCharacter("c", { discard: true });
                expect(held()).toBe(0);
            }
            put.mockRestore();
            const next = composer();
            await open(next, a);
            expect(next.input).toBe(end === "gone with its chat" ? "" : "only copy");
            if (end === "stored by the next screen")
                expect(await drive(journal.readComposer(a))).toMatchObject({ input: "only copy" });
            if (end === "cleared after its return") {
                expect(held()).toBe(1);
                next.input = "";
            }
            await drive(next.flush());
            expect(held()).toBe(0);
        });

        describe("beside another window", () => {
            const first = "First sentence.";
            const more = "First sentence. And a second one.";
            const notes = "{{file::notes.txt::Buy milk}}";
            /** An original in the translation box, with a text file behind its translation. */
            const withFile = {
                input: `Its translation${notes}`,
                translate: first,
                pair: { fileTagsLength: notes.length, language: "ko" },
            };
            /** Fills the boxes, and links them as their translation and the Draft hook did. */
            function fill(
                value: ReturnType<typeof createComposer>,
                { pair, hookDraft, ...text }: Partial<ComposerValue>,
            ) {
                Object.assign(value, text);
                if (hookDraft) value.hookDrafts.set(a, value.draft);
                value.reverseDrafts.clear();
                if (!pair) return;
                const { input: destination, translate: source } = value;
                const fileTags = destination.slice(destination.length - pair.fileTagsLength);
                value.reverseDrafts.set(a, { source, destination, fileTags, language: pair.language });
            }
            /**
             * A closed screen whose text is stored, and another window that shows the same text. That one opens
             * before the screen closes: in this test both share the page's memory.
             */
            async function closeBesideAnother(closed = screen(), type = () => void (closed.value.input = first)) {
                closed.value.switchTo(a);
                type();
                await drive(closed.value.flush());
                const other = screen();
                const recovery = await open(other.value, a);
                if (recovery) other.sends.adopt(ref, { ...recovery, input: recovery.text });
                expect(boxes(other.value)).toEqual(boxes(closed.value));
                closed.value.destroy();
                await settle();
                return other;
            }

            it.each([
                ["went on with it", more],
                ["sent it", ""],
                ["cleared it", ""],
            ])("shows what is stored when the other window %s", async (action, left) => {
                vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                const { value: other } = await closeBesideAnother();
                if (action === "sent it") other.beginSend(a, { snapshot: boxes(other), userMessageId: "sent-there" });
                other.input = left;
                await drive(other.flush());
                if (action === "sent it") other.settleSend(a, "sent-there", true);
                const { value: next } = screen();
                await open(next, a);
                expect(next.input).toBe(left);
                next.input += " Written here.";
                await drive(next.flush());
                expect(await drive(journal.readComposer(a))).toMatchObject({ input: `${left} Written here.` });
                // This page does not hold the chat, so nothing shows that the text was sent.
                const filed = action === "went on with it" ? [] : [{ value: { input: first } }];
                expect(await drive(journal.listDrafts())).toMatchObject(filed);
            });

            const nothing = { input: "", draft: "", translate: "", files: [] };
            /** Holds the chat with these user messages. The answer adds one that another window has sent. */
            function holdChat(...before: string[]) {
                const message: object[] = before.map((data, id) => ({ role: "user", data, chatId: `before-${id}` }));
                const chat = () => ({ id: "a", name: "A", message: [...message], note: "", localLore: [] });
                const revision = () => `00000000-0000-0000-0000-000000000000:${message.length}:${message.length}`;
                const chats = [chat()];
                installFlatDatabaseWithChats({ characters: [{ chaId: "c", type: "character", name: "C", chats }] });
                seedChats(
                    [{ characterId: "c", id: "a", revision: revision() }],
                    [{ characterId: "c", revision: "o1", ids: ["a"] }],
                );
                return (sent: { data: string; role?: string; chatId?: string; translation?: object }) => {
                    message.push({ role: "user", chatId: "sent-there", ...sent });
                    acceptRemoteChat({ characterId: "c", id: "a", revision: revision(), data: chat() as any });
                };
            }
            /** The other window has emptied the box, by a send or without one, and the person comes back here. */
            async function comeBack(other: ReturnType<typeof screen>, landed = checks.landed) {
                Object.assign(other.value, nothing);
                await drive(other.value.flush());
                const refreshed = vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                const { value: next } = screen();
                next.switchTo(a);
                await drive(next.restore(a, { ...checks, landed }));
                expect(boxes(next)).toEqual(nothing);
                const listed = (await drive(journal.listDrafts())).filter(({ target }) => target === a);
                expect(refreshed).toHaveBeenCalledTimes(listed.length);
                return listed;
            }

            const picture = "{{inlayed::picture}}";
            it.each<[string, Partial<ComposerValue>, Parameters<ReturnType<typeof holdChat>>[0] | null, boolean]>([
                [
                    "sent its own text over it",
                    { input: first },
                    { data: "Written there", translation: { text: "Typed there" } },
                    true,
                ],
                ["cleared it", { input: first }, null, true],
                ["got a reply that begins like it", { input: first }, { role: "char", data: first }, true],
                ["sent it", { input: first }, { data: first }, false],
                ["sent it with more behind it", { input: first }, { data: more }, false],
                ["sent it with its file", { input: first, files: ["picture"] }, { data: more + picture }, false],
                ["sent it without its file", { input: first, files: ["picture"] }, { data: first }, true],
                ["sent its file alone", { files: ["picture"] }, { data: picture }, false],
                [
                    "sent more of it in another translation",
                    { input: "Its translation", translate: first },
                    { data: "Another translation", translation: { text: more } },
                    false,
                ],
                [
                    "sent it with its text file in another translation",
                    withFile,
                    { data: `Another translation${notes}`, translation: { text: first + notes } },
                    false,
                ],
                [
                    "sent it without its text file",
                    withFile,
                    { data: "Another translation", translation: { text: first } },
                    true,
                ],
                [
                    "sent only what the translation here shows of it",
                    { input: "Its translation", translate: more, pair: { fileTagsLength: 0 } },
                    { data: "Its translation", translation: { text: first } },
                    true,
                ],
                ["sent its own while it had no translation", { translate: first }, { data: "Written there" }, true],
                ["sent it from the Draft box", { input: "Original", draft: first }, { data: first }, false],
                ["sent only what was beside the Draft box", { input: first, draft: "Draft" }, { data: first }, true],
                [
                    "sent another Draft of the same original",
                    { input: "Original", draft: first },
                    { data: "Another Draft", translation: { text: "Original" } },
                    true,
                ],
                [
                    "sent another Draft of it while the one here was as its hook wrote it",
                    { input: first, draft: "Draft by the hook", hookDraft: true },
                    { data: "Another Draft", translation: { text: first } },
                    false,
                ],
            ])("tells what became of text typed here when the other window %s", async (_, text, sent, filed) => {
                const arrive = holdChat("Sent long ago", first, "Hello");
                const closed = screen();
                const other = await closeBesideAnother(closed, () => fill(closed.value, text));
                if (sent) arrive(sent);
                const entry = { createdAt: T0, value: { input: "", translate: "", files: [], ...text } };
                expect(await comeBack(other)).toMatchObject(filed ? [entry] : []);
            });

            it.each(["did not hold the chat before", "cannot load the chat", "lists the same text of another chat"])(
                "files the text typed here when the page %s",
                async (reason) => {
                    if (reason === "cannot load the chat") holdChat();
                    const other = await closeBesideAnother();
                    if (reason === "did not hold the chat before") holdChat(first);
                    if (reason === "cannot load the chat")
                        vi.spyOn(chatStore, "ensureChatWindowLoaded").mockRejectedValue(new Error("offline"));
                    if (reason === "lists the same text of another chat")
                        await drive(journal.fileComposer(b, { input: first, translate: "", files: [] }, T0));
                    expect(await comeBack(other)).toMatchObject([{ value: { input: first } }]);
                },
            );

            it("keeps what is typed while the chat is looked through for the text that was sent", async () => {
                const arrive = holdChat();
                const { value: other } = await closeBesideAnother();
                arrive({ data: first });
                other.input = "";
                await drive(other.flush());
                const { value: next } = screen();
                const load = chatStore.ensureChatWindowLoaded;
                vi.spyOn(chatStore, "ensureChatWindowLoaded").mockImplementation((asked) => {
                    next.input += " Typed at once.";
                    return load(asked);
                });
                await open(next, a);
                expect(next.input).toBe(`${first} Typed at once.`);
                await drive(next.flush());
                expect(await drive(journal.readComposer(a))).toMatchObject({ input: next.input });
                expect(await drive(journal.listDrafts())).toEqual([]);
            });

            describe("that sends a text while it still stands in the box here", () => {
                type Box = ReturnType<typeof createComposer>;
                /** A box with `text`, typed here or shown by a reload. */
                async function show(text: Partial<ComposerValue>, reloaded = false): Promise<Box> {
                    vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                    const { value } = screen();
                    if (reloaded) await drive(journal.putComposer(a, { ...nothing, ...text }));
                    await open(value, a);
                    if (!reloaded) fill(value, text);
                    await drive(value.flush());
                    return value;
                }
                /** The box after a visit to Settings. `there` has happened in the other window before it. */
                async function visitSettings(box: Box, there: () => Promise<unknown>): Promise<Box> {
                    await there();
                    box.destroy();
                    await settle();
                    const { value: next } = screen();
                    await open(next, a);
                    await drive(next.flush());
                    return next;
                }
                const boxAfter = async (
                    text: Partial<ComposerValue>,
                    there: () => Promise<unknown>,
                    reloaded = false,
                ) => boxes(await visitSettings(await show(text, reloaded), there));
                // The other window's send or its typing takes the stored text.
                const take = () => drive(journal.removeComposersOf("c", "a"));
                const writeOver = () => drive(journal.putComposer(a, { ...nothing, input: "Written there" }));
                type Arrive = ReturnType<typeof holdChat>;
                /** A message this page has not sent. The page remembers the ids of its own beyond each test. */
                let elsewhere = 0;
                const arriveFrom = (arrive: Arrive, message: Parameters<Arrive>[0]) =>
                    arrive({ chatId: `elsewhere-${++elsewhere}`, ...message });

                it.each<[string, Partial<ComposerValue>, Parameters<Arrive>[0]]>([
                    ["a text", { input: first }, { data: first }],
                    ["a text with its file", { input: first, files: ["picture"] }, { data: first + picture }],
                    ["a Draft", { input: "Original", draft: first }, { data: first }],
                    [
                        "an original that had no translation here",
                        { input: "Outdated", translate: first },
                        { data: "Its translation", translation: { text: first } },
                    ],
                    [
                        "such an original with its text file",
                        { input: "Outdated" + notes, translate: first, pair: { fileTagsLength: notes.length } },
                        { data: "Its translation" + notes, translation: { text: first + notes } },
                    ],
                ])("takes %s out of the box", async (_, text, sent) => {
                    const arrive = holdChat("Hello");
                    const send = () => take().then(() => arriveFrom(arrive, sent));
                    for (const reloaded of [false, true]) {
                        expect(await boxAfter(text, send, reloaded)).toEqual(nothing);
                        expect(await drive(journal.readComposer(a))).toBeNull();
                        const next = { ...nothing, input: "Written there" };
                        expect(await boxAfter(text, () => send().then(writeOver), reloaded)).toEqual(next);
                        expect(await drive(journal.listDrafts())).toEqual([]);
                        await take();
                    }
                });

                it("takes it out of the box also when a reload showed it before the chat had loaded", async () => {
                    const arrive = holdChat("Hello");
                    const unloaded = vi.spyOn(chatStore, "findChat").mockReturnValue(undefined);
                    vi.spyOn(chatStore, "ensureChatWindowLoaded").mockImplementationOnce(async () => {
                        await Promise.resolve();
                        unloaded.mockRestore();
                        return chatStore.findChat(ref);
                    });
                    const send = () => take().then(() => arriveFrom(arrive, { data: first }));
                    expect(await boxAfter({ input: first }, send, true)).toEqual(nothing);
                });

                it("takes it out of the box also after an earlier visit that changed nothing", async () => {
                    const arrive = holdChat("Hello");
                    const box = await visitSettings(await show({ input: first }), async () => {});
                    expect(box.input).toBe(first);
                    const send = () => take().then(() => arriveFrom(arrive, { data: first }));
                    expect(boxes(await visitSettings(box, send))).toEqual(nothing);
                });

                it.each<[string, string, (arrive: Arrive) => Promise<unknown>]>([
                    [
                        "another device sends a message that begins with it",
                        "ok",
                        async (arrive) => arriveFrom(arrive, { data: "ok, go on" }),
                    ],
                    [
                        "another device sends one that begins with it and the other window typed its own",
                        "ok",
                        (arrive) => writeOver().then(() => arriveFrom(arrive, { data: "ok, go on" })),
                    ],
                    [
                        "a message has the text without its file",
                        first,
                        (arrive) => take().then(() => arriveFrom(arrive, { data: first })),
                    ],
                    [
                        "a reply says the same words",
                        first,
                        (arrive) => take().then(() => arriveFrom(arrive, { role: "char", data: first })),
                    ],
                    ["the chat has held the same words before", "Hello", take],
                ])("keeps the text in the box when %s", async (reason, text, there) => {
                    const arrive = holdChat("Hello");
                    const files = reason === "a message has the text without its file" ? ["picture"] : [];
                    const written = { ...nothing, input: text, files };
                    expect(await boxAfter(written, () => there(arrive))).toEqual(written);
                    expect(await drive(journal.readComposer(a))).toMatchObject({ input: text, files });
                });

                it.each<[string, Partial<ComposerValue>, Parameters<Arrive>[0]]>([
                    [
                        "the translation of less of it",
                        { input: "Its translation", translate: more, pair: { fileTagsLength: 0 } },
                        { data: "Its translation", translation: { text: first } },
                    ],
                    [
                        "another Draft of the same original",
                        { input: "Original", draft: first },
                        { data: "Another Draft", translation: { text: "Original" } },
                    ],
                ])("keeps the text in the box when the other window sent %s", async (_, text, sent) => {
                    const arrive = holdChat("Hello");
                    const send = () => take().then(() => arriveFrom(arrive, sent));
                    const { pair, ...written } = { ...nothing, ...text };
                    for (const reloaded of [false, true]) expect(await boxAfter(text, send, reloaded)).toEqual(written);
                });

                it.each(["had not loaded", "showed an older part", "was at a part far from it"])(
                    "keeps words in the box that an old message holds too when the chat %s as they were stored",
                    async (state) => {
                        holdChat("Hello");
                        const shown = vi.spyOn(chatStore, "findChat");
                        if (state === "had not loaded") shown.mockReturnValue(undefined);
                        if (state === "showed an older part")
                            vi.spyOn(chatStore, "chatWindow").mockReturnValue({ hasNewer: true } as never);
                        const there = async () => {
                            await take();
                            const old = { role: "user", data: first, chatId: "old" };
                            const held = { role: "user", data: "Hello", chatId: "before-0" };
                            const message = state === "was at a part far from it" ? [old] : [held, old];
                            shown.mockReturnValue({ message } as never);
                        };
                        const written = { ...nothing, input: first };
                        expect(await boxAfter(written, there)).toEqual(written);
                    },
                );

                it("keeps the text of a second visit that ends before the first one was looked at", async () => {
                    const arrive = holdChat("Hello");
                    const box = await show({ input: first });
                    await take();
                    arriveFrom(arrive, { data: first });
                    let answer!: (row: null) => void;
                    const asked = new Promise<null>((resolve) => (answer = resolve));
                    vi.spyOn(journal, "storedComposer").mockReturnValueOnce(asked);
                    box.destroy();
                    await settle();
                    const { value: second } = screen();
                    second.switchTo(a);
                    // Nothing more can be stored, so only this page has the new text.
                    await drive(fillJournal(factory));
                    second.input = "Typed on the second visit";
                    second.destroy();
                    await settle();
                    answer(null);
                    await settle();
                    const { value: next } = screen();
                    await open(next, a);
                    expect(next.input).toBe("Typed on the second visit");
                });

                it("keeps the same words typed again while their first send from here runs", async () => {
                    const arrive = holdChat("Hello");
                    const written = { ...nothing, input: first };
                    const { userMessageId } = send(screen(), first);
                    const land = () => take().then(() => arrive({ data: first, chatId: userMessageId }));
                    expect(await boxAfter(written, land)).toEqual(written);
                });
            });

            it("files text that was put back here when the other window sent its own", async () => {
                const arrive = holdChat();
                await drive(journal.putComposer(a, { input: first, translate: "", files: [] }));
                const closed = screen();
                await open(closed.value, a);
                const other = await closeBesideAnother(closed, () => {});
                arrive({ data: "Written there" });
                expect(await comeBack(other)).toMatchObject([{ createdAt: T0, value: { input: first } }]);
            });

            it("files nothing that the other window sent before it wrote its next text", async () => {
                const arrive = holdChat();
                const { value: other } = await closeBesideAnother();
                arrive({ data: first });
                other.input = "The next message";
                await drive(other.flush());
                const { value: next } = screen();
                await open(next, a);
                expect(next.input).toBe("The next message");
                expect(await drive(journal.listDrafts())).toEqual([]);
            });

            const answer = { data: "Changed by a script" };
            const beside = [{ value: { input: "", draft: "Beside it" } }];
            it.each([
                ["had sent it before the visit", "", answer, []],
                ["sent it again", "", answer, []],
                ["sent it again", "Beside it", answer, beside],
                ["cleared it", "", null, [{ value: { input: "answer lost" } }]],
            ])("a failed send put back here: the other window %s, beside it %j", async (action, draft, sent, filed) => {
                const arrive = holdChat("Hello");
                const closed = screen();
                let id = "";
                const other = await closeBesideAnother(closed, () => {
                    const attempt = send(closed, "answer lost");
                    id = attempt.userMessageId;
                    closed.value.settleSend(a, id, false);
                    closed.sends.adopt(ref, attempt);
                    closed.value.placeSend(a, attempt);
                    closed.value.draft = draft;
                    if (action === "had sent it before the visit") arrive({ ...answer, chatId: id });
                });
                if (action === "sent it again") arrive({ ...answer, chatId: id });
                const landed = async (asked: string) => !!chatStore.heldMessageById(ref, asked);
                const listed = await comeBack(other, landed as typeof checks.landed);
                expect(listed).toMatchObject(filed);
                // Under its own id the list drops it once that send turns out to have arrived.
                if (!sent) expect(listed).toMatchObject([{ value: { userMessageId: id } }]);
                else for (const entry of listed) expect(entry).not.toMatchObject({ value: { userMessageId: id } });
            });

            it.each(["before the return", "while its text is filed"])(
                "leaves nothing of a chat that was deleted %s",
                async (moment) => {
                    const refreshed = vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                    holdChat("Hello");
                    const { value: other } = await closeBesideAnother();
                    other.input = "";
                    await drive(other.flush());
                    const remove = () => acceptRemoteChat({ characterId: "c", id: "a", revision: null, data: null });
                    const file = journal.fileComposer;
                    const filing = vi.spyOn(journal, "fileComposer").mockImplementation(async (...text) => {
                        const id = await file(...text);
                        remove();
                        return id;
                    });
                    if (moment === "before the return") remove();
                    await open(screen().value, a);
                    await settle();
                    expect(filing).toHaveBeenCalledTimes(moment === "before the return" ? 0 : 1);
                    expect(await drive(journal.listDrafts())).toEqual([]);
                    expect(refreshed).not.toHaveBeenCalled();
                },
            );

            it.each(["is still there", "was cleared"])(
                "lists text once that the other window's failed send had already moved to the list and that %s",
                async (state) => {
                    vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                    const other = screen();
                    await open(other.value, a);
                    const closed = screen();
                    closed.value.switchTo(a);
                    closed.value.input = first;
                    await drive(closed.value.flush());
                    closed.value.destroy();
                    await settle();
                    const failed = { input: "Sent there", userMessageId: "other-window" };
                    other.sends.adopt(ref, failed);
                    other.value.placeSend(a, failed);
                    await drive(other.value.flush());
                    if (state === "was cleared") other.value.input = "";
                    await drive(other.value.flush());
                    const listed = [{ value: { input: first } }];
                    expect(await drive(journal.listDrafts())).toMatchObject(listed);
                    const { value: next } = screen();
                    await open(next, a);
                    expect(next.input).toBe(state === "was cleared" ? "" : failed.input);
                    expect(await drive(journal.listDrafts())).toMatchObject(listed);
                },
            );

            it.each(["went on with it", "cleared it"])(
                "keeps what is typed before the stored text was read again when the other window %s",
                async (action) => {
                    vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                    const { value: other } = await closeBesideAnother();
                    other.input = action === "cleared it" ? "" : more;
                    await drive(other.flush());
                    const { value: next } = screen();
                    next.switchTo(a);
                    const restoring = next.restore(a, checks);
                    next.input += " Typed at once.";
                    await drive(restoring);
                    await drive(next.flush());
                    expect(next.input).toBe(`${first} Typed at once.`);
                    expect(await drive(journal.readComposer(a))).toMatchObject({ input: `${first} Typed at once.` });
                    const drafts = await drive(journal.listDrafts());
                    expect(drafts).toMatchObject(action === "cleared it" ? [] : [{ value: { input: more } }]);
                },
            );

            /** The other window leaves `text`. The person comes back here, does `act` with the box and leaves again. */
            async function visit(
                other: ReturnType<typeof createComposer>,
                text: string,
                act = async (_: typeof other) => {},
            ) {
                now += HOUR;
                other.input = text;
                await drive(other.flush());
                const { value: next } = screen();
                await open(next, a);
                expect(next.input).toBe(text);
                await act(next);
                next.destroy();
                await settle();
            }

            it("files the text typed here before the box takes one of the other window's own", async () => {
                const refreshed = vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                const { value: other } = await closeBesideAnother();
                await visit(other, "Written there");
                expect(refreshed).toHaveBeenCalled();
                const filed = [{ createdAt: T0, value: { input: first } }];
                expect(await drive(journal.listDrafts())).toMatchObject(filed);
                // The box now holds text that was not typed here, also after a visit that changed nothing.
                await visit(other, "Written there");
                await visit(other, "Rewritten there");
                expect(await drive(journal.listDrafts())).toMatchObject(filed);
                await visit(other, "Rewritten there", async (box) => void (box.input += " And here."));
                await visit(other, "Written once more there");
                expect(await drive(journal.listDrafts())).toMatchObject([
                    ...filed,
                    { value: { input: "Rewritten there And here." } },
                ]);
            });

            it("files text that Apply brought back once the other window had cleared its own", async () => {
                vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                vi.spyOn(draftJournals, "pageDraftJournal").mockReturnValue(journal);
                holdChat();
                const { value: other } = await closeBesideAnother();
                await visit(other, "Written there");
                await visit(other, "", async (box) => {
                    const [entry] = await drive(journal.listDrafts());
                    // Apply takes a box of its own page.
                    other.switchTo(b);
                    expect(await drive(restoreComposerDraft(entry as ComposerRecovery))).toBe(true);
                    other.switchTo(a);
                    expect(box.input).toBe(first);
                    expect(await drive(journal.listDrafts())).toEqual([]);
                });
                await visit(other, "Rewritten there");
                expect(await drive(journal.listDrafts())).toMatchObject([{ value: { input: first } }]);
            });

            it("files the text typed here also when it was typed over two days ago", async () => {
                vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                const { value: other } = await closeBesideAnother();
                now += 49 * HOUR;
                other.input = "Written there";
                await drive(other.flush());
                await open(screen().value, a);
                expect(await drive(journal.listDrafts())).toMatchObject([{ createdAt: now, value: { input: first } }]);
            });

            it.each(["after a reload", "after its send failed on a visit to Settings"])(
                "files text that was put back here %s before the box takes the other window's own",
                async (cause) => {
                    vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                    if (cause === "after a reload")
                        await drive(journal.putComposer(a, { input: first, translate: "", files: [] }));
                    else {
                        const sent = screen();
                        const { userMessageId } = send(sent, first);
                        sent.value.destroy();
                        await settle();
                        sent.value.settleSend(a, userMessageId, false);
                    }
                    const closed = screen();
                    await open(closed.value, a);
                    expect(closed.value.input).toBe(first);
                    const { value: other } = await closeBesideAnother(closed, () => {});
                    other.input = "Written there";
                    await drive(other.flush());
                    const { value: next } = screen();
                    await open(next, a);
                    expect(next.input).toBe("Written there");
                    expect(await drive(journal.listDrafts())).toMatchObject([{ value: { input: first } }]);
                },
            );

            it("files nothing when the text is the same there", async () => {
                const { value: other } = await closeBesideAnother();
                for (const text of ["Written there", first]) {
                    other.input = text;
                    await drive(other.flush());
                }
                const { value: next } = screen();
                await open(next, a);
                expect(next.input).toBe(first);
                expect(await drive(journal.listDrafts())).toEqual([]);
            });

            const original = { input: "Its translation", translate: first };
            const typed = { input: first, translate: "Its translation" };
            const longer = { input: "Another translation", translate: more };
            it.each<[string, string, Partial<ComposerValue>, object]>([
                ["nothing", "the original", { ...original, pair: { fileTagsLength: 0, language: "ko" } }, longer],
                [
                    "nothing",
                    "the original that has no translation yet",
                    { ...original, pair: { fileTagsLength: 0 } },
                    longer,
                ],
                ["nothing", "the original and its text file", withFile, { ...longer, input: longer.input + notes }],
                ["nothing", "the main box", typed, { input: more, translate: "Another translation" }],
                ["the text", "the original without its text file", withFile, longer],
                [
                    "the text",
                    "the translation of the original",
                    { ...original, pair: { fileTagsLength: 0, language: "ko" } },
                    { input: "Its translation, longer" },
                ],
                [
                    "the text",
                    "the translation of the main box",
                    { ...typed, pair: { fileTagsLength: 0, language: "" } },
                    { input: "Another text", translate: "Its translation, longer" },
                ],
            ])("files %s when the other window went on with %s", async (files, _, here, there) => {
                vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                const closed = screen();
                const { value: other } = await closeBesideAnother(closed, () => fill(closed.value, here));
                Object.assign(other, { translate: "" }, there);
                await drive(other.flush());
                const { value: next } = screen();
                await open(next, a);
                expect(boxes(next)).toEqual(boxes(other));
                expect(await drive(journal.listDrafts())).toMatchObject(files === "nothing" ? [] : [{ value: here }]);
            });

            it.each([
                ["Written there", "the journal has no room for it"],
                ["Written there", "more is typed at that moment"],
                ["", "the journal has no room for it"],
                ["", "more is typed at that moment"],
            ])("keeps the text typed here in the box while the other window has %j and %s", async (theirs, reason) => {
                vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                const { value: other } = await closeBesideAnother();
                other.input = theirs;
                await drive(other.flush());
                const full = reason === "the journal has no room for it";
                if (full) await drive(fillJournal(factory));
                const held = countHolds();
                const { value: next } = screen();
                const file = journal.fileComposer;
                vi.spyOn(journal, "fileComposer").mockImplementation(async (...text) => {
                    const id = await file(...text);
                    if (!full) next.input += " Typed at once.";
                    return id;
                });
                await open(next, a);
                await drive(next.flush());
                expect(next.input).toBe(full ? first : `${first} Typed at once.`);
                // Only this page has the text while it cannot be stored.
                expect(held()).toBe(full ? 1 : 0);
                const drafts = await drive(journal.listDrafts());
                expect(drafts).toMatchObject(full || !theirs ? [] : [{ value: { input: theirs } }]);
                const stored = await drive(journal.readComposer(a));
                expect(stored?.input ?? "").toBe(full ? theirs : next.input);
            });

            it.each([
                ["cleared it", "", undefined],
                ["put a failed send of its own back", "Another text", "other-window"],
            ])("replaces a failed send's ids when the other window %s", async (action, input, id) => {
                const closed = screen();
                const attempt = { input: "", userMessageId: "", requestId: undefined as string | undefined };
                const other = await closeBesideAnother(closed, () => {
                    Object.assign(attempt, send(closed, "answer lost"));
                    closed.value.settleSend(a, attempt.userMessageId, false);
                    closed.sends.adopt(ref, attempt);
                    closed.value.placeSend(a, attempt);
                });
                other.value.input = "";
                await drive(other.value.flush());
                if (id) {
                    other.sends.adopt(ref, { input, userMessageId: id });
                    other.value.placeSend(a, { input, userMessageId: id });
                    await drive(other.value.flush());
                }
                const next = screen();
                await open(next.value, a);
                expect(next.value.input).toBe(input);
                const retry = (text: string) =>
                    next.sends.retryIdFor(ref, { input: text, draft: "", translate: "", files: [] })?.userMessageId;
                expect([retry("answer lost"), retry(input)]).toEqual([undefined, id]);
            });

            it.each(["expired and was purged", "cannot be read"])(
                "keeps text whose stored copy %s while the screen was closed",
                async (reason) => {
                    await closeBesideAnother();
                    if (reason === "cannot be read")
                        vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(() => {
                            throw new DOMException("no read", "UnknownError");
                        });
                    else {
                        now = T0 + 48 * HOUR;
                        await drive(journal.purgeExpired());
                        expect(await drive(row(factory, a))).toBeUndefined();
                    }
                    const { value: next } = screen();
                    await open(next, a);
                    expect(next.input).toBe(first);
                },
            );

            it("keeps text the other window had written over before the screen closed, and files the other", async () => {
                vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                const held = countHolds();
                const [closed, other] = [composer(), composer()];
                for (const [window, text] of [
                    [closed, "Written here"],
                    [other, "Written there later"],
                ] as const) {
                    window.switchTo(a);
                    window.input = text;
                    await drive(window.flush());
                }
                closed.destroy();
                await settle();
                // Only this page has the text now.
                expect(held()).toBe(1);
                const next = composer();
                await open(next, a);
                await drive(next.flush());
                expect(next.input).toBe("Written here");
                expect(await drive(journal.readComposer(a))).toMatchObject({ input: "Written here" });
                expect(await drive(journal.listDrafts())).toMatchObject([{ value: { input: "Written there later" } }]);
                expect(held()).toBe(0);
            });
        });

        it("lets the page go once a closed screen's text is stored", async () => {
            const held = countHolds();
            const closed = composer();
            closed.switchTo(a);
            closed.input = "stored on the way out";
            closed.destroy();
            expect(held()).toBe(1);
            expect(await drive(journal.readComposer(a))).toMatchObject({ input: "stored on the way out" });
            await settle();
            expect(held()).toBe(0);
        });

        function send({ value, sends }: ReturnType<typeof screen>, input: string) {
            value.switchTo(a);
            value.input = input;
            const attempt = { input, ...sends.idsFor(ref, input) };
            value.beginSend(a, { snapshot: { input, draft: "", translate: "", files: [] }, ...attempt });
            value.input = "";
            return attempt;
        }

        it.each([false, true])(
            "keeps a failed send's ids with its text and drops the text if the send has landed (%s)",
            async (landed) => {
                const closed = screen();
                const { userMessageId, requestId, ...attempt } = send(closed, "answer lost");
                const ids = { userMessageId, requestId };
                const outcome = { landed: false, ok: false, selected: true, composerEmpty: true };
                closed.sends.settle(ref, { ...attempt, ...ids }, { ...outcome, requestUncertain: true });
                closed.value.settleSend(a, userMessageId, false, { requestId, retainedRequestId: requestId });
                closed.value.placeSend(a, { ...attempt, ...ids });
                closed.value.destroy();

                const next = screen();
                next.value.switchTo(a);
                expect(next.value.input).toBe("answer lost");
                // A press before the check has answered must still repeat the same send.
                expect(next.sends.retryIdFor(ref, { ...snapshot(next.value), draft: "" })).toEqual(ids);
                const check = vi.fn(async () => landed);
                await drive(next.value.restore(a, { ...checks, landed: check }));
                expect(check).toHaveBeenCalledExactlyOnceWith(userMessageId);
                expect(next.value.input).toBe(landed ? "" : "answer lost");
                const stored = await drive(journal.readComposer(a));
                if (landed) expect(stored).toBeNull();
                else expect(stored).toMatchObject({ input: "answer lost", ...ids });
                // Typed anew after it landed, the same text is another message.
                next.value.input = "answer lost";
                expect(next.sends.retryIdFor(ref, { ...snapshot(next.value), draft: "" })).toEqual(
                    landed ? undefined : ids,
                );
            },
        );

        it("brings back text typed again during its send, also when that send lands", async () => {
            const closed = screen();
            const { userMessageId } = send(closed, "continue");
            closed.value.input = "continue";
            closed.value.destroy();
            const next = screen();
            next.value.switchTo(a);
            await drive(next.value.restore(a, { ...checks, landed: async () => true }));
            closed.value.settleSend(a, userMessageId, true);
            expect(next.value.input).toBe("continue");
            expect(await drive(journal.readComposerSend(a))).toBeNull();
            const stored = await drive(journal.readComposer(a));
            expect(stored).toMatchObject({ input: "continue" });
            expect(stored).not.toHaveProperty("userMessageId");
        });

        it.each(["fails", "lands"])(
            "holds the unload warning for a running send that only the page has, until it %s",
            async (end) => {
                await drive(fillJournal(factory));
                const held = countHolds();
                const closed = screen();
                const { userMessageId } = send(closed, "no answer yet");
                closed.value.destroy();
                await settle();
                expect(held()).toBe(1);
                closed.value.settleSend(a, userMessageId, end === "lands");
                expect(held()).toBe(end === "lands" ? 0 : 1);
                const next = screen();
                await open(next.value, a);
                expect(next.value.input).toBe(end === "lands" ? "" : "no answer yet");
                // Back in the box it is unsent text like any other: held until stored or cleared.
                expect(held()).toBe(end === "lands" ? 0 : 1);
                next.value.input = "";
                expect(held()).toBe(0);
            },
        );

        it("ends the unload warning of an arrived send that only the page has with the Draft text beside it", async () => {
            withoutStorage();
            const held = countHolds();
            const closed = composer();
            closed.switchTo(a);
            Object.assign(closed, { input: "Sent text", draft: "Unsent draft" });
            closed.beginSend(a, { snapshot: boxes(closed), userMessageId: "answer-lost" });
            closed.input = "";
            closed.destroy();
            closed.settleSend(a, "answer-lost", false);
            await settle();
            const next = composer();
            next.switchTo(a);
            await drive(next.restore(a, { ...checks, landed: async () => true }));
            await settle();
            expect(boxes(next)).toEqual({ input: "", draft: "Unsent draft", translate: "", files: [] });
            next.draft = "";
            expect(held()).toBe(0);
        });

        it.each(["is discarded", "is stored beside the next send", "turns out to have arrived"])(
            "ends the unload warning of a failed send that only the page has once the next send moved it and it %s",
            async (end) => {
                vi.setSystemTime(now);
                vi.spyOn(draftJournals, "pageDraftJournal").mockReturnValue(journal);
                const transaction = vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(() => {
                    throw new DOMException("no space", "QuotaExceededError");
                });
                const held = countHolds();
                const current = screen();
                const first = send(current, "First");
                await settle();
                expect(held()).toBe(1);
                current.value.settleSend(a, first.userMessageId, false);
                if (end !== "is discarded") transaction.mockRestore();
                if (end === "turns out to have arrived")
                    vi.spyOn(chatStore, "findChat").mockReturnValue({
                        message: [{ role: "user", data: "First", chatId: first.userMessageId }],
                    } as never);
                const second = send(current, "Second");
                await settle();
                current.value.settleSend(a, second.userMessageId, true);
                await drive(recoveryDrafts.refresh());
                const texts = recoveryDrafts.entries.map((entry) => entry.scope === "composer" && entry.value.input);
                expect(texts).toEqual(end === "turns out to have arrived" ? [] : ["First"]);
                if (end === "is discarded") {
                    expect(held()).toBe(1);
                    transaction.mockRestore();
                    await drive(recoveryDrafts.remove(recoveryDrafts.entries[0].id));
                }
                expect(held()).toBe(0);
            },
        );

        it("keeps a failed send cleared whose return could not be stored before the screen closed", async () => {
            const closed = screen();
            const attempt = send(closed, "Not wanted any more");
            await settle();
            const put = vi.spyOn(journal, "putComposer").mockResolvedValue("failed");
            closed.value.settleSend(a, attempt.userMessageId, false);
            closed.sends.adopt(ref, attempt);
            closed.value.placeSend(a, attempt);
            closed.value.destroy();
            await settle();
            put.mockRestore();
            const next = screen();
            await open(next.value, a);
            expect(next.value.input).toBe("Not wanted any more");
            next.value.input = "";
            await drive(next.value.flush());
            await open(next.value, b);
            await open(next.value, a);
            expect(next.value.input).toBe("");
            expect(await drive(journal.readComposerSend(a))).toBeNull();
        });
    });
});
