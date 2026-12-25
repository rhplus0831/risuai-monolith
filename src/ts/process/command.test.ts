import { expectNoChatWork } from "src/ts/storage/tests/expectNoChatWork";
import { expectedRemoval } from "src/ts/storage/tests/expectedTextEdit";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreBackedServer } from "../storage/tests/storeBackedServer";

// Slash commands (`command.ts`) over the real chat module and the real server store: every chat
// write goes through the module by id, addressed to the chat captured when the line started, and
// the CBS parser gets that chat too. The server send, the parser, alerts, TTS, lore, and the
// server's manual trigger are stand-ins here (their own tests cover them).

const hooks = vi.hoisted(() => ({
    sends: [] as { index: number; arg: any }[],
    input: null as null | ((prompt: string) => Promise<string>),
    /** The named manual triggers handed to the server. */
    serverRuns: [] as { char: any; name: string; ref: any }[],
    /** What a manual trigger does to the chat. */
    trigger: null as null | ((ref: any) => void),
}));

vi.mock("../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertInput: vi.fn((prompt: string) => hooks.input?.(prompt) ?? Promise.resolve("typed")),
        alertSelect: vi.fn(async () => "1"),
    }),
);
vi.mock("./tts", () => ({ sayTTS: vi.fn() }));
// The parser stand-in shows which chat and card a parse was given: `{{chat}}` becomes that chat's id,
// `{{lastmessageid}}` the last index of the message count it was given, and `{{description}}` the card's.
type ParseArg = { chatRef?: { chatId: string } | null; totalMessages?: number; chara?: { desc?: string } };
vi.mock("../parser/parser.svelte", () => ({
    risuChatParser: vi.fn((text: string, arg?: ParseArg) =>
        text
            .replace(/\{\{chat\}\}/g, arg?.chatRef?.chatId ?? "none")
            .replace(/\{\{lastmessageid\}\}/g, arg?.totalMessages ? String(arg.totalMessages - 1) : "none")
            .replace(/\{\{description\}\}/g, arg?.chara?.desc ?? "none"),
    ),
}));
// The real sendChat with only the server work stubbed: a test shows that a line generated nothing.
vi.mock("./index.svelte", async (importOriginal) => {
    const actual = await importOriginal<typeof import("./index.svelte")>();
    return {
        ...actual,
        sendChat: vi.fn((index: number, arg: any) => {
            hooks.sends.push({ index, arg });
            return actual.sendChat(index, arg);
        }),
    };
});
vi.mock("./serverGeneration", () => ({
    sendChatOnServer: vi.fn(async () => ({ ok: true, outcome: "started" })),
}));
vi.mock("./lorebook.svelte", () => ({ loadLoreBookV3Prompt: vi.fn(async () => ({ actives: [] })) }));
vi.mock("./modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../globalApi.svelte", async () => (await import("../tests/globalApiMock")).createGlobalApiMock());
vi.mock("./serverCommands", async () =>
    (await import("src/ts/process/tests/serverCommandsMock")).createServerCommandsMock({
        runServerManualTrigger: vi.fn(async (char: any, name: string, ref: any) => {
            hooks.serverRuns.push({ char, name, ref });
            hooks.trigger?.(ref);
            return "started" as const;
        }),
    }),
);

import { isCommandLine, processMultiCommand } from "./command";
import { alertConfirm, alertError, alertMd, alertNormal, alertSelect } from "../alert";
import { language } from "src/lang";
import { isDebugLogEnabled, setDebugLogEnabled } from "../diagnostics/debugLog";
import * as chat from "../storage/chatStore.svelte";
import { characterList } from "../storage/characterStore.svelte";
import { initializeRecords, patchRawCharacter } from "../storage/records.svelte";
import { takeRecordFields } from "src/ts/storage/tests/takeRecordFields";
import { selectCharacter } from "../storage/selection.svelte";
import { settings } from "../storage/settingsViews.svelte";

const m = (id: string, data: string, role: "user" | "char" = "user") => ({ role, data, chatId: id }) as any;
const texts = (ref: chat.ChatRef) => chat.findChat(ref)!.message.map((message) => message.data);
const ids = (ref: chat.ChatRef) => chat.findChat(ref)!.message.map((message) => message.chatId);

let server: StoreBackedServer;
let chatNumber = 0;

/** One save cycle by hand (take, apply on the server, acknowledge). */
function commit() {
    const work = chat.takeChatWork(new Set());
    const result =
        work.groups.length + work.orders.length === 0
            ? { chats: [], chatOrders: [] }
            : server.store.applyChanges({
                  chats: work.groups.map(({ characterId, chatId, baseRevision, ops }) => ({
                      characterId,
                      chatId,
                      baseRevision,
                      ops,
                  })),
                  chatOrders: work.orders.map(({ characterId, baseRevision, ids }) => ({
                      characterId,
                      baseRevision,
                      ids,
                  })),
              });
    chat.ackChatWork(work, result.chats as any, result.chatOrders as any);
    return { work, result };
}

/** A fresh chat of character `c` with messages a, b, c, d, saved and selected. */
function freshChat(): chat.ChatRef {
    chatNumber += 1;
    const created = chat.createChat(
        "c",
        {
            id: `chat${chatNumber}`,
            name: `Chat ${chatNumber}`,
            note: "",
            localLore: [],
            promptPresetId: "prompt",
            modelPresetId: "model",
            bindedPersona: "persona",
            message: [m("a", "A", "char"), m("b", "B"), m("c", "C", "char"), m("d", "D")],
        } as any,
        { select: true },
    );
    commit();
    return { chaId: "c", chatId: created.id! };
}

beforeAll(async () => {
    server = await StoreBackedServer.create();
    const characters = server.kind("characters");
    server.store.applyChanges({
        ops: [{ kind: characters, id: "c", baseRevision: null, data: { chaId: "c", name: "C", type: "character" } }],
        chats: [
            {
                characterId: "c",
                chatId: "first",
                baseRevision: null,
                ops: [
                    { op: "create", chat: { id: "first", name: "First", note: "", localLore: [], message: [] } as any },
                ],
            },
        ],
    });
    const read = server.store.readKinds([characters], { chats: true });
    // The characters are records: installed into the records, so the selection (by id) sees them.
    const raw = {
        characters: read.kinds.characters.map((record) => record.data),
        botPresets: [{ id: "prompt", name: "Prompt" }],
        modelPresets: [{ id: "model", name: "Model" }],
        personas: [{ id: "persona", name: "Persona" }],
    };
    initializeRecords(takeRecordFields(raw));
    chat.seedChats(read.chats!, read.chatOrders!);
    chat.assembleChats(characterList(), read.chats!, read.chatOrders!);
    chat.initializeChats();
    selectCharacter("c");
});

afterAll(() => {
    server.close();
});

beforeEach(() => {
    hooks.sends.length = 0;
    hooks.input = null;
    hooks.trigger = null;
    chat.releaseFeedLocks();
    hooks.serverRuns.length = 0;
    vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
});

it("logs lorebook activation details only with debug logging enabled", async () => {
    const previous = isDebugLogEnabled();
    const ref = freshChat();
    const activation = { actives: [] };
    try {
        setDebugLogEnabled(false);
        await expect(processMultiCommand("/test_lorebook", ref)).resolves.toBe(JSON.stringify(activation));
        expect(console.log).not.toHaveBeenCalled();
        expect(alertNormal).toHaveBeenLastCalledWith("");

        setDebugLogEnabled(true);
        await expect(processMultiCommand("/test_lorebook", ref)).resolves.toBe(JSON.stringify(activation));
        expect(console.log).toHaveBeenCalledExactlyOnceWith(activation);
    } finally {
        setDebugLogEnabled(previous);
    }
});

describe("/?", () => {
    it("documents every command handled by processCommand in the help dialog and no longer advertises /multisend", async () => {
        const source = readFileSync(resolve(__dirname, "command.ts"), "utf8");
        const commandSource = source.match(/^async function processCommand\b[\s\S]*?^}/m)?.[0];
        expect(commandSource).toBeDefined();
        const commands = Array.from(commandSource!.matchAll(/^\s*case\s+"([^"]+)"\s*:/gm), ([, name]) => name);
        expect(commands.length).toBeGreaterThan(0);

        vi.mocked(alertMd).mockClear();
        expect(await processMultiCommand("/?", freshChat())).toBe("help");
        expect(alertMd).toHaveBeenCalledTimes(1);
        const markdown = vi.mocked(alertMd).mock.calls[0][0];
        const headings = Array.from(markdown.matchAll(/^\s*# \/(\S+)/gm), ([, name]) => name);
        expect(headings).toEqual(expect.arrayContaining(commands));
        expect(markdown).toContain("rest of the line is text");
        expect(headings).not.toContain("multisend");
        expect(markdown).not.toMatch(/multisend/i);
    });

    it("warns about /del and shows usable JSON examples with the selected button's index", async () => {
        const ref = freshChat();
        await processMultiCommand("/?", ref);
        const { ParseMarkdown } =
            await vi.importActual<typeof import("../parser/parser.svelte")>("../parser/parser.svelte");
        const dialog = document.createElement("div");
        dialog.innerHTML = await ParseMarkdown(vi.mocked(alertMd).mock.lastCall![0]);
        expect.soft(dialog.textContent).toMatch(/keep only the last.*delete.*without confirmation/i);
        expect.soft(dialog.textContent).toContain("zero-based index");
        const examples = Array.from(dialog.querySelectorAll("code"), (element) => element.textContent!);
        const buttons = examples.find((example) => example.startsWith("/buttons "));
        const len = examples.find((example) => example.startsWith("/len "));
        expect(await processMultiCommand(buttons ?? "", ref)).toBe("1");
        expect(alertSelect).toHaveBeenCalledWith(["Yes", "No"]);
        expect(await processMultiCommand(len ?? "", ref)).toBe("2");
    });

    it("explains that /echo and /popup preserve the incoming pipe", async () => {
        const ref = freshChat();
        await processMultiCommand("/?", ref);
        const help = vi.mocked(alertMd).mock.lastCall![0];
        for (const name of ["echo", "popup"]) {
            expect(await processMultiCommand(`/pass kept | /${name} shown`, ref)).toBe("kept");
            const section = help.split(`# /${name} `)[1].split("# /")[0];
            expect(section).toMatch(/pipe.*unchanged/i);
        }
    });
});

it("recognizes the hidden multisend token after an earlier command and leaves its argument unevaluated", async () => {
    const ref = freshChat();
    const { risuChatParser } = await import("../parser/parser.svelte");
    const { alertNormal } = await import("../alert");
    vi.mocked(risuChatParser).mockClear();
    vi.mocked(alertNormal).mockClear();
    expect(await processMultiCommand("/echo before|  multisend {{setvar::x::1}}|/send after", ref)).toBe("");
    expect(vi.mocked(alertNormal).mock.calls).toEqual([
        ["before"],
        [expect.stringMatching(/\/multisend.*removed|removed.*\/multisend/i)],
    ]);
    expect(vi.mocked(risuChatParser).mock.calls.map(([text]) => text)).not.toContainEqual(
        expect.stringContaining("setvar"),
    );
    expect(texts(ref)).toEqual(["A", "B", "C", "D"]);
    expect(await processMultiCommand("/multisendfoo", ref)).toBe(false);
});

describe("/cut and /del", () => {
    it("removes immediately without a retraction question or mark for cut and del under structured memory", async () => {
        const auth = await import("../storage/serverAuth");
        const fetch = vi.spyOn(auth, "authFetch").mockResolvedValue(new Response("{}", { status: 503 }));
        vi.mocked(alertConfirm).mockClear();
        for (const command of ["/cut 1", "/cut 1-3", "/cut c", "/del 2"]) {
            const ref = freshChat();
            chat.setChatMeta(ref, { memoryMode: "structuredMemory" });
            commit();
            expect(await processMultiCommand(command, ref)).toBe("");
            const expected =
                command === "/cut 1"
                    ? ["b"]
                    : command === "/cut 1-3"
                      ? ["a", "d"]
                      : command === "/cut c"
                        ? ["c"]
                        : ["a", "b"];
            const { work } = commit();
            expect(
                work.groups.flatMap(({ ops }) => ops).filter(({ op }) => op === "remove"),
                command,
            ).toEqual([
                expected.length === 1
                    ? expectedRemoval(expected[0], expected[0].toUpperCase())
                    : { op: "remove", ids: expected },
            ]);
            expect(
                server.chat("c", ref.chatId)!.data.message.every((message) => !expected.includes(message.chatId!)),
                command,
            ).toBe(true);
        }
        expect(fetch).not.toHaveBeenCalled();
        expect(alertConfirm).not.toHaveBeenCalled();
    });

    it("/cut with one index removes that message by id (it used to assign the spliced-out message as the whole list)", async () => {
        const ref = freshChat();
        expect(await processMultiCommand("/cut 1")).toBe("");
        expect(texts(ref)).toEqual(["A", "C", "D"]);
        expect(await processMultiCommand("/cut 2")).toBe("");
        expect(texts(ref)).toEqual(["A", "C"]);
        expect(await processMultiCommand("/cut 7")).toBe("");
        expect(texts(ref)).toEqual(["A", "C"]);
        const { work } = commit();
        expect(work.groups[0].ops).toEqual([expectedRemoval("b", "B"), expectedRemoval("d", "D")]);
        expect(server.texts("c", ref.chatId)).toEqual(["A", "C"]);
        // A negative index removes the last message of a fresh chat.
        const negativeRef = freshChat();
        expect(await processMultiCommand("/cut -1")).toBe("");
        expect(texts(negativeRef)).toEqual(["A", "B", "C"]);
        commit();
        expect(server.texts("c", negativeRef.chatId)).toEqual(["A", "B", "C"]);
    });

    it.each(["x-y", "3f1c2b6e-1234-4abc-9def-0123456789ab"])(
        "/cut with unmatched hyphenated id %s removes nothing",
        async (id) => {
            const ref = freshChat();
            expect(await processMultiCommand(`/cut ${id}`, ref)).toBe("");
            expect(texts(ref)).toEqual(["A", "B", "C", "D"]);
            const { work } = commit();
            expect(work.groups).toEqual([]);
            expect(server.texts("c", ref.chatId)).toEqual(["A", "B", "C", "D"]);
        },
    );

    it("/cut with a range keeps the messages of the range (as a slice does) and removes the rest", async () => {
        const ref = freshChat();
        expect(await processMultiCommand("/cut 1-3")).toBe("");
        expect(texts(ref)).toEqual(["B", "C"]);
        expect(ids(ref)).toEqual(["b", "c"]);
        commit();
        expect(server.texts("c", ref.chatId)).toEqual(["B", "C"]);
    });

    it("/cut with a message id removes that message", async () => {
        const ref = freshChat();
        expect(await processMultiCommand("/cut c")).toBe("");
        expect(ids(ref)).toEqual(["a", "b", "d"]);
        commit();
        expect(server.texts("c", ref.chatId)).toEqual(["A", "B", "D"]);
    });

    it("/del keeps the last N messages", async () => {
        const ref = freshChat();
        expect(await processMultiCommand("/del 2")).toBe("");
        expect(texts(ref)).toEqual(["C", "D"]);
        const { work } = commit();
        expect(work.groups[0].ops).toEqual([{ op: "remove", ids: ["a", "b"] }]);
        expect(server.texts("c", ref.chatId)).toEqual(["C", "D"]);
        expect(await processMultiCommand("/del x")).toBe("");
        expect(texts(ref)).toEqual(["C", "D"]);
        expect(await processMultiCommand("/del 0")).toBe("");
        expect(texts(ref)).toEqual([]);
        commit();
        expect(server.texts("c", ref.chatId)).toEqual([]);
    });

    it.each(["/del 4", "/del 6", "/del 100", "/del -1"])("%s deletes nothing from a chat of four", async (line) => {
        const ref = freshChat();
        expect(await processMultiCommand(line, ref)).toBe("");
        expect(texts(ref)).toEqual(["A", "B", "C", "D"]);
        expect(commit().work.groups).toEqual([]);
    });
});

describe("a line sent while the end of the chat is not on screen", () => {
    /** Holds two rows of a saved chat, as a long chat is held, then another device adds E and F. */
    async function chatBehind(rows: { startIndex?: number } = {}, characterVersionId?: string) {
        const ref = freshChat();
        if (characterVersionId) {
            chat.setChatMeta(ref, { characterVersionId });
            commit();
        }
        vi.spyOn(await import("../storage/serverAuth"), "authFetch").mockImplementation(server.fetch);
        expect(await chat.loadChatWindow(ref, { ...rows, limit: 2 })).toBe(true);
        server.chatBatch([
            {
                characterId: "c",
                chatId: ref.chatId,
                baseRevision: server.chat("c", ref.chatId)!.revision,
                ops: [{ op: "append", messages: [m("e", "E", "char"), m("f", "F")], anchor: { end: true } }],
            },
        ]);
        expect(texts(ref)).toEqual(rows.startIndex === 0 ? ["A", "B"] : ["C", "D"]);
        return ref;
    }
    /** Sends the line, then what the server holds: the error's text when the line stopped, else null. */
    async function sendLine(line: string, ref: chat.ChatRef) {
        const stopped = await processMultiCommand(line, ref).then(
            () => null,
            (error: Error) => error.message,
        );
        commit();
        return { stopped, stored: server.texts("c", ref.chatId) };
    }

    it.each([
        ["/cut -1", ["A", "B", "C", "D", "E"]],
        // A range removes what lies outside it, the unseen end included.
        ["/cut 0-4", ["A", "B", "C", "D"]],
        ["/del 3", ["D", "E", "F"]],
        ["/comment note", ["A", "B", "C", "D", "E", "F<Comment>\nnote\n</Comment>"]],
        // Nothing of the line runs before it stops, or sending it again would cut a second message.
        ["/cut 0 | /del 5", ["B", "C", "D", "E", "F"]],
        ["/pass -1 | /cut", ["A", "B", "C", "D", "E"]],
    ])("stops %s with a notice, and runs it when it is sent again", async (line, expected) => {
        const ref = await chatBehind();
        expect(await sendLine(line, ref)).toEqual({
            stored: ["A", "B", "C", "D", "E", "F"],
            stopped: language.slashCommandEndNotShown,
        });
        expect(texts(ref)).toEqual(["A", "B", "C", "D", "E", "F"]);
        expect(await sendLine(line, ref)).toEqual({ stored: expected, stopped: null });
    });

    it("stops a line sent from an older part of the chat", async () => {
        const ref = await chatBehind({ startIndex: 0 });
        expect(await sendLine("/del 2", ref)).toEqual({
            stored: ["A", "B", "C", "D", "E", "F"],
            stopped: language.slashCommandEndNotShown,
        });
    });

    it("names the unseen end before a character version it cannot use", async () => {
        const ref = await chatBehind({}, "deleted");
        const stored = ["A", "B", "C", "D", "E", "F"];
        // The load already brings E and F: with only the version named, the next try would cut F.
        expect(await sendLine("/cut -1", ref)).toEqual({ stored, stopped: language.slashCommandEndNotShown });
        expect(await sendLine("/cut -1", ref)).toEqual({ stored, stopped: language.characterVersions.gone });
        chat.setChatMeta(ref, {}, ["characterVersionId"]);
        expect(await sendLine("/cut -1", ref)).toEqual({ stored: stored.slice(0, -1), stopped: null });
    });

    it.each([
        ["/cut 1", ["A", "C", "D", "E", "F"]],
        ["/cut c", ["A", "B", "D", "E", "F"]],
        ["/setvar key=n 1", ["A", "B", "C", "D", "E", "F"]],
    ])("runs %s, which does not depend on the end", async (line, expected) => {
        const ref = await chatBehind();
        expect(await sendLine(line, ref)).toEqual({ stored: expected, stopped: null });
    });
});

describe("a line sent before the tab heard of a change on another device", () => {
    const remove = (id: string) => ({ op: "remove", ids: [id] });
    const add = (anchor: object) => ({ op: "append", messages: [m("n", "new")], anchor });
    /** Sends the line with C and D on screen of A to E, as a long chat is held, once another device made the change. */
    async function sendAfter(change: object, line: string, rows: { startIndex?: number } = { startIndex: 2 }) {
        const ref = freshChat();
        chat.appendMessage(ref, m("e", "E", "char"));
        commit();
        vi.spyOn(await import("../storage/serverAuth"), "authFetch").mockImplementation(server.fetch);
        expect(await chat.loadChatWindow(ref, { ...rows, limit: 2 })).toBe(true);
        expect(texts(ref)).toEqual(rows.startIndex === 2 ? ["C", "D"] : ["D", "E"]);
        const { revision } = server.chat("c", ref.chatId)!;
        server.chatBatch([{ characterId: "c", chatId: ref.chatId, baseRevision: revision, ops: [change as any] }]);
        const changed = server.texts("c", ref.chatId);
        const send = async () => {
            const stopped = await processMultiCommand(line, ref).then(
                () => null,
                (error: Error) => error.message,
            );
            commit();
            return { stopped, stored: server.texts("c", ref.chatId) };
        };
        return { changed, send };
    }

    it.each<[string, object, string[]]>([
        ["/cut 2", remove("a"), ["B", "C", "E"]],
        ["/cut 3", remove("c"), ["A", "B", "D"]],
        ["/cut 2", add({ start: true }), ["new", "A", "C", "D", "E"]],
        // Not held, so only its number tells it from the others.
        ["/cut 1", remove("a"), ["B", "D", "E"]],
        ["/cut 4", remove("a"), ["B", "C", "D", "E"]],
        ["/cut a | /cut 1", remove("b"), ["C", "E"]],
        // The last message was not on screen, and the one that is now the last was not the last then.
        ["/cut -1", remove("e"), ["A", "B", "C"]],
        ["/del 1", remove("e"), ["D"]],
        ["/trigger go | /cut 2", remove("a"), ["B", "C", "E"]],
    ])(
        "stops %s, whose number means another message after %j, until it is sent again",
        async (line, change, expected) => {
            const { changed, send } = await sendAfter(change, line);
            expect(await send()).toEqual({ stored: changed, stopped: language.slashCommandEndNotShown });
            expect(await send()).toEqual({ stored: expected, stopped: null });
        },
    );

    it.each<[string, object, string[]]>([
        ["/cut -2", remove("d"), ["A", "B", "E"]],
        ["/cut 2-5", remove("a"), ["D", "E"]],
        ["/pass 2 | /cut", remove("a"), ["B", "C", "E"]],
        ["/del 3 | /cut 0", remove("d"), ["C", "E"]],
    ])("stops %s after %j also with the end on screen", async (line, change, expected) => {
        const { changed, send } = await sendAfter(change, line, {});
        expect(await send()).toEqual({ stored: changed, stopped: language.slashCommandEndNotShown });
        expect(await send()).toEqual({ stored: expected, stopped: null });
    });

    it.each<[string, object, string[]]>([
        ["/cut 2", remove("d"), ["A", "B", "E"]],
        ["/cut 0", remove("c"), ["B", "D", "E"]],
        ["/cut 3", add({ end: true }), ["A", "B", "C", "E", "new"]],
        ["/cut 1 | /cut 0", add({ end: true }), ["C", "D", "E", "new"]],
        ["/cut d", remove("a"), ["B", "C", "E"]],
        ["/cut d | /cut 4", { op: "meta", set: { name: "Renamed" } }, ["A", "B", "C", "E"]],
        ["/cut 4 | /cut 0", { op: "meta", set: { name: "Renamed" } }, ["B", "C", "D"]],
        ["/trigger go | /cut 2", { op: "meta", set: { name: "Renamed" } }, ["A", "B", "D", "E"]],
    ])("runs %s at once after %j, which leaves its numbers as they were", async (line, change, expected) => {
        const { send } = await sendAfter(change, line);
        expect(await send()).toEqual({ stored: expected, stopped: null });
    });

    it("runs /del at once when an older message went", async () => {
        const { send } = await sendAfter(remove("a"), "/del 2", {});
        expect(await send()).toEqual({ stored: ["D", "E"], stopped: null });
    });
});

describe("the messages a line's numbers count in", () => {
    const append = (anchor: object) => ({ op: "append", messages: [m("n", "new")], anchor });
    /** What another device, or a trigger of the line, does to the chat. */
    const EDITS = {
        "deletes the first message": { op: "remove", ids: ["a"] },
        "deletes the last message": { op: "remove", ids: ["d"] },
        "adds a message": append({ end: true }),
        "puts a message first": append({ start: true }),
    };
    /** Applies the edit on the server, and its copy arrives in this tab. */
    function edit(ref: chat.ChatRef, name: keyof typeof EDITS) {
        const { revision } = server.chat("c", ref.chatId)!;
        server.chatBatch([{ characterId: "c", chatId: ref.chatId, baseRevision: revision, ops: [EDITS[name] as any] }]);
        chat.acceptRemoteChat(server.chat("c", ref.chatId)!);
    }

    it.each<[string, string, keyof typeof EDITS, string[]]>([
        ["/input Which? | /cut {{pipe}}", "1", "deletes the first message", ["C", "D"]],
        // The message the answer names is gone already.
        ["/input Which? | /cut {{pipe}}", "0", "deletes the first message", ["B", "C", "D"]],
        ["/input Which? | /cut {{pipe}} | /cut 0", "1", "puts a message first", ["new", "C", "D"]],
        ["/input Sure? | /cut -1", "yes", "adds a message", ["A", "B", "C", "new"]],
        ["/input Sure? | /cut {{lastmessageid}}", "yes", "deletes the first message", ["B", "C"]],
        ["/input Sure? | /cut {{lastmessageid}}", "yes", "adds a message", ["A", "B", "C", "new"]],
        ["/input Range? | /cut {{pipe}}", "0-2", "adds a message", ["A", "B", "new"]],
        ["/input How many? | /del {{pipe}}", "2", "adds a message", ["C", "D", "new"]],
        [
            "/input Note? | /comment {{pipe}}",
            "noted",
            "adds a message",
            ["A", "B", "C", "D<Comment>\nnoted\n</Comment>", "new"],
        ],
        [
            "/input Note? | /comment {{pipe}}",
            "noted",
            "deletes the last message",
            ["A", "B", "C<Comment>\nnoted\n</Comment>"],
        ],
    ])("%s, answered %s while another device %s, leaves %j", async (line, answer, meanwhile, expected) => {
        const ref = freshChat();
        hooks.input = async () => {
            edit(ref, meanwhile);
            return answer;
        };
        await processMultiCommand(line, ref);
        commit();
        expect(server.texts("c", ref.chatId)).toEqual(expected);
    });

    it.each([
        ["/cut 0 | /cut 0", ["C", "D"]],
        ["/cut a | /cut 0", ["C", "D"]],
        ["/cut 0-3 | /cut -1", ["A", "B"]],
        ["/del 3 | /cut 0", ["C", "D"]],
        ["/trigger go | /del 2", ["D", "new"]],
        ["/trigger go | /cut -1", ["A", "B", "C", "D"]],
    ])("%s counts in the chat as the line's earlier command left it", async (line, expected) => {
        const ref = freshChat();
        hooks.trigger = () => edit(ref, "adds a message");
        await processMultiCommand(line, ref);
        commit();
        expect(server.texts("c", ref.chatId)).toEqual(expected);
    });
});

describe("messages and variables", () => {
    it("/sendas appends the whole status-window reply as one character message", async () => {
        const ref = freshChat();
        const reply =
            '<STATUS>[ DATE: 2024.05.01 | TIME: 09:08 | LOC: ROOM 6 | TIME LIMIT: 35:59:00 ]\n"Wait," she said. "Go."';

        expect(await processMultiCommand(`/sendas ${reply}`, ref)).not.toBe(false);
        expect(
            chat
                .findChat(ref)!
                .message.slice(4)
                .map(({ role, data }) => ({ role, data })),
        ).toEqual([{ role: "char", data: reply }]);
    });

    it("/send and /comment preserve literal text and trim only its edges", async () => {
        const ref = freshChat();
        const literal = '"Wait,"  she said. hp=10 | ready\n  "Go."';

        expect(await processMultiCommand(`/send\n  ${literal} \n`, ref)).not.toBe(false);
        expect(await processMultiCommand(`/comment \n  ${literal} \n`, ref)).not.toBe(false);
        expect(
            chat
                .findChat(ref)!
                .message.slice(4)
                .map(({ role, data }) => ({ role, data })),
        ).toEqual([{ role: "user", data: `${literal}<Comment>\n${literal}\n</Comment>` }]);
    });

    it("text commands after a pipe take the remaining text and substitute the piped value", async () => {
        const ref = freshChat();

        expect(await processMultiCommand("/pass piped words | /sendas", ref)).not.toBe(false);
        expect(await processMultiCommand("/pass x | /sendas a | b", ref)).not.toBe(false);
        expect(
            await processMultiCommand("/pass piped words | /sendas\n{{pipe}} / {{pipe}} / {{slot}} / {{slot}}", ref),
        ).not.toBe(false);
        expect(await processMultiCommand("/sendasSuffix ignored", ref)).toBe(false);
        expect(
            chat
                .findChat(ref)!
                .message.slice(4)
                .map(({ role, data }) => ({ role, data })),
        ).toEqual([
            { role: "char", data: "piped words" },
            { role: "char", data: "a | b" },
            { role: "char", data: "piped words / {{pipe}} / piped words / {{slot}}" },
        ]);
    });

    it("other commands still split pipes outside quotes, unquote arguments, and read named arguments", async () => {
        const ref = freshChat();

        expect(await processMultiCommand('/pass "a | b" | /setvar key=note {{pipe}} | /getvar key=note', ref)).toBe(
            "a | b",
        );
        expect(chat.findChat(ref)!.scriptstate).toEqual({ $note: "a | b" });
    });

    it("preserves inner and unmatched quotes in arguments and surrounding quotes in piped values", async () => {
        const ref = freshChat();
        expect(await processMultiCommand('/pass say "hi" now', ref)).toBe('say "hi" now');
        expect(await processMultiCommand('/pass "starts here', ref)).toBe('"starts here');
        expect(await processMultiCommand('/pass ends here"', ref)).toBe('ends here"');
        hooks.input = async () => '"quoted value"';
        expect(await processMultiCommand("/input Value? | /pass {{pipe}}", ref)).toBe('"quoted value"');
        expect(await processMultiCommand("/input Value? | /pass {{slot}}", ref)).toBe('"quoted value"');
    });

    it("/send, /sendas, and /comment write through the module", async () => {
        const ref = freshChat();
        expect(await processMultiCommand("/send hello there")).toBe("");
        expect(await processMultiCommand("/sendas as the character")).toBe("");
        expect(await processMultiCommand("/comment a remark")).toBe("");
        const messages = chat.findChat(ref)!.message;
        expect(messages.slice(4).map((message) => [message.role, message.data])).toEqual([
            ["user", "hello there"],
            ["char", "as the character<Comment>\na remark\n</Comment>"],
        ]);
        commit();
        expect(server.texts("c", ref.chatId).slice(4)).toEqual([
            "hello there",
            "as the character<Comment>\na remark\n</Comment>",
        ]);
    });

    it("/getvar of a missing variable answers null without writing; /setvar and /addvar merge the one variable into the chat's scriptstate", async () => {
        const ref = freshChat();
        expect(await processMultiCommand("/getvar key=missing")).toBe("null");
        expectNoChatWork(chat);
        expect((chat.findChat(ref) as any).scriptstate).toBeUndefined();
        // Another tab sets `$other` meanwhile: a whole-map write from this tab's copy would drop it.
        server.chatBatch([
            {
                characterId: "c",
                chatId: ref.chatId,
                baseRevision: server.chat("c", ref.chatId)!.revision,
                ops: [{ op: "meta", merge: { scriptstate: { $other: "kept" } } }],
            },
        ]);
        expect(await processMultiCommand("/setvar key=hp 5 | /getvar key=hp")).toBe("5");
        expect(await processMultiCommand("/addvar key=hp 3 | /getvar key=hp")).toBe("8");
        expect((chat.findChat(ref) as any).scriptstate).toEqual({ $hp: "8" });
        const { work } = commit();
        // The two merges of `$hp` folded into one (set and unset appear once a merge coalesces).
        expect(work.groups[0].ops).toEqual([{ op: "meta", set: {}, unset: [], merge: { scriptstate: { $hp: "8" } } }]);
        expect((server.chat("c", ref.chatId)!.data as any).scriptstate).toEqual({ $other: "kept", $hp: "8" });
    });

    it("an unknown command is not a command (the line is sent as text)", async () => {
        const ref = freshChat();
        const { risuChatParser } = await import("../parser/parser.svelte");
        const load = vi.spyOn(chat, "ensureChatLoaded");
        vi.mocked(risuChatParser).mockClear();
        for (const line of ["/nosuchcommand {{chat}}", "/sendmore x", "/multisendfoo", "/path/to/file", "/"]) {
            expect(await processMultiCommand(line, ref)).toBe(false);
        }
        expect(load).not.toHaveBeenCalled();
        expect(risuChatParser).not.toHaveBeenCalled();
        expect(texts(ref)).toEqual(["A", "B", "C", "D"]);
        expect(await processMultiCommand("/pass before | /nosuchcommand {{chat}}", ref)).toBe(false);
        expect(load).toHaveBeenCalledTimes(1);
        expect(vi.mocked(risuChatParser).mock.calls.map(([text]) => text)).toEqual(["before"]);
    });

    it.each([
        ["/cut 0", true],
        ["/setvar key=hp 10 | /cut 0", true],
        ['/pass "a | /nosuchcommand" | /echo', true],
        ["/send a | /nosuchcommand", true],
        ["/multisend a | /nosuchcommand", true],
        ["/", false],
        ["/nosuchcommand", false],
        ["/sendmore x", false],
        ["/pass before | /nosuchcommand", false],
        ["/echo a |", false],
    ])("knows before running it whether a line consists of commands: %s", async (line, commands) => {
        expect(isCommandLine(line)).toBe(commands);
        expect((await processMultiCommand(line, freshChat())) !== false).toBe(commands);
        // Only a leading slash starts a command.
        expect(isCommandLine(line.slice(1))).toBe(false);
    });

    it("leaves an older transcript window intact for an unknown slash line and hydrates for a known command", async () => {
        const ref = freshChat();
        const auth = await import("../storage/serverAuth");
        const fetch = vi.spyOn(auth, "authFetch").mockImplementation(server.fetch);
        expect(await chat.loadChatWindow(ref, { startIndex: 0, limit: 2 })).toBe(true);
        expect(chat.chatWindow(ref)?.hasNewer).toBe(true);
        fetch.mockClear();

        expect(await processMultiCommand("/notes/today", ref)).toBe(false);
        expect(texts(ref)).toEqual(["A", "B"]);
        expect(fetch).not.toHaveBeenCalled();

        expect(await processMultiCommand("/pass {{chat}}", ref)).toBe(ref.chatId);
        expect(texts(ref)).toEqual(["A", "B", "C", "D"]);
        expect(fetch).toHaveBeenCalledOnce();
    });
});

describe("the chat a line started in", () => {
    it("keeps writing the chat captured at the start, with its CBS, when the selection moves while a command waits", async () => {
        const refK = freshChat();
        const refJ = freshChat();
        chat.selectChat("c", refK.chatId);
        hooks.input = async () => {
            chat.selectChat("c", refJ.chatId);
            return "typed";
        };
        expect(await processMultiCommand("/input question | /setvar key=v {{chat}} | /send in {{chat}}")).toBe("");
        expect(chat.currentChatRef()).toEqual(refJ);
        expect((chat.findChat(refK) as any).scriptstate).toEqual({ $v: refK.chatId });
        expect(texts(refK).at(-1)).toBe(`in ${refK.chatId}`);
        expect((chat.findChat(refJ) as any).scriptstate).toBeUndefined();
        expect(texts(refJ)).toEqual(["A", "B", "C", "D"]);
    });

    it("consumes the line without writing anything when its chat goes away while a command waits", async () => {
        const refK = freshChat();
        const refJ = freshChat();
        chat.selectChat("c", refK.chatId);
        hooks.input = async () => {
            // Another tab deletes the chat for good; its chat list arrives.
            server.deleteChatForever("c", refK.chatId);
            chat.acceptRemoteCollection(server.store.readRefs([], { chatCollections: ["c"] }).chatCollections[0]);
            return "typed";
        };
        expect(await processMultiCommand("/input question | /send after the wait")).toBe("");
        expect(chat.findChat(refK)).toBeUndefined();
        expect(chat.chatList("c").map((entry) => entry.id)).not.toContain(refK.chatId);
        expect(texts(refJ)).toEqual(["A", "B", "C", "D"]);
        expect(chat.currentChatRef()).not.toBeNull();
        expect(hooks.sends).toEqual([]);
        // The line left nothing to send, and the server holds no chat under the id.
        expect(chat.takeChatWork(new Set())).toEqual({ groups: [], orders: [] });
        expect(server.chat("c", refK.chatId)).toBeNull();
        expect(server.texts("c", refJ.chatId)).toEqual(["A", "B", "C", "D"]);
    });

    it("consumes the pending send without writing when its chat owner is archived during input", async () => {
        const ref = freshChat();
        hooks.input = async () => {
            patchRawCharacter(ref.chaId, [["type", "group"]]);
            return "typed";
        };
        try {
            const result = await processMultiCommand("/input question | /send after the wait", ref);
            expect({ result, messages: texts(ref) }).toEqual({ result: "", messages: ["A", "B", "C", "D"] });
        } finally {
            patchRawCharacter(ref.chaId, [["type", "character"]]);
            selectCharacter(ref.chaId);
        }
    });

    describe.each([
        [
            "deleted for good",
            (ref: chat.ChatRef) => {
                server.deleteChatForever(ref.chaId, ref.chatId);
                chat.acceptRemoteCollection(
                    server.store.readRefs([], { chatCollections: [ref.chaId] }).chatCollections[0],
                );
            },
        ],
        [
            "moved to trash",
            (ref: chat.ChatRef) => {
                const answer = server.store.changeChatTrash(
                    "trash",
                    { characterId: ref.chaId, chatId: ref.chatId, revision: server.chat("c", ref.chatId)!.revision },
                    server.store.epoch(),
                    server.chatHeld,
                );
                if ("error" in answer) throw new Error(answer.error);
                chat.noteRemoteChat(ref, answer.revision, undefined, { trashedAt: answer.trashedAt });
            },
        ],
    ])("a chat %s by another tab while its character version loads", (_, vanish) => {
        it.each([
            "/send late",
            "/comment late",
            "/cut 1",
            "/setvar key=late 1",
            "/echo late",
            "/pass x | /send late",
            // `false` would make the composer send the whole line as a message.
            "/pass x | /nosuchcommand",
        ])("consumes %s without effect", async (line) => {
            const ref = freshChat();
            // The selected chat's character is read for display: a chat pinned while selected would have
            // its version loaded before the command asks for it.
            chat.selectChat("c", "first");
            const versionId = `version-${ref.chatId}`;
            server.set("characterVersions", versionId, {
                id: versionId,
                characterId: "c",
                label: "Archive",
                createdAt: 1,
                card: { name: "Archived C" },
            });
            patchRawCharacter("c", [
                ["versions", [{ id: versionId, label: "Archive", characterVersion: "1", createdAt: 1 }]],
            ]);
            chat.setChatMeta(ref, { characterVersionId: versionId });
            commit();
            const auth = await import("../storage/serverAuth");
            let versionReads = 0;
            vi.spyOn(auth, "authFetch").mockImplementation(async (path, init) => {
                const answer = await server.fetch(path, init);
                if (String(init?.body).includes(versionId)) {
                    versionReads += 1;
                    vanish(ref);
                }
                return answer;
            });
            vi.mocked(alertError).mockClear();
            vi.mocked(alertNormal).mockClear();

            expect(await processMultiCommand(line, ref)).toBe("");
            expect(versionReads).toBe(1);
            expect(chat.isActiveChat(ref)).toBe(false);
            expect(alertError).not.toHaveBeenCalled();
            expect(alertNormal).not.toHaveBeenCalled();
            expect(chat.takeChatWork(new Set())).toEqual({ groups: [], orders: [] });
        });
    });

    it.each([
        "/send x",
        "/sendas x",
        "/comment x",
        "/cut 1-3",
        "/cut 1",
        "/cut c",
        "/del 1",
        "/setvar key=x 1",
        "/addvar key=x 1",
        "/getvar key=x",
        "/test_lorebook",
    ])("consumes %s without effect when there is no chat", async (line) => {
        const selected = freshChat();
        vi.mocked(alertNormal).mockClear();
        expect(await processMultiCommand(line, null)).toBe("");
        expect(alertNormal).not.toHaveBeenCalled();
        expect(texts(selected)).toEqual(["A", "B", "C", "D"]);
        expect(chat.takeChatWork(new Set())).toEqual({ groups: [], orders: [] });
    });

    it("/trigger runs the manual trigger on the server for the line's chat and writes nothing in the tab", async () => {
        const ref = freshChat();
        expect(await processMultiCommand("/trigger greet")).toBeUndefined();
        expect(hooks.serverRuns).toEqual([{ char: expect.objectContaining({ chaId: "c" }), name: "greet", ref }]);
        expect(texts(ref)).toEqual(["A", "B", "C", "D"]);
        expect(commit().work.groups).toEqual([]);
    });
});

describe("the card a line runs on", () => {
    const useVersion = (ref: chat.ChatRef, id: string) => chat.setChatMeta(ref, { characterVersionId: id });
    beforeEach(async () => {
        vi.spyOn(await import("../storage/serverAuth"), "authFetch").mockImplementation(server.fetch);
        const card = { name: "C", desc: "archived" };
        server.set("characterVersions", "archive", { id: "archive", characterId: "c", label: "", createdAt: 1, card });
        patchRawCharacter("c", [
            ["versions", [{ id: "archive", label: "", characterVersion: "1", createdAt: 1 }]],
            ["desc", "old"],
        ]);
    });

    it("still finishes the line when the chat gets a version that is gone while a command waits", async () => {
        const ref = freshChat();
        hooks.input = async () => {
            useVersion(ref, "deleted");
            return "yes";
        };
        // Stopped in its middle, the line would stay in the box, and sending it again would cut B too.
        expect(await processMultiCommand("/cut 0 | /input Sure? | /setvar key=done 1", ref)).toBe("");
        expect(texts(ref)).toEqual(["B", "C", "D"]);
        expect(chat.findChat(ref)!.scriptstate).toEqual({ $done: "1" });
    });

    const rewrite = () => patchRawCharacter("c", [["desc", "new"]]);
    it.each<[string, string, (ref: chat.ChatRef) => unknown]>([
        ["a trigger of the line rewrites it", "new", rewrite],
        ["the chat gets another version", "archived", (ref) => useVersion(ref, "archive")],
        [
            "a trigger rewrites it and the chat gets a version that is gone",
            "new",
            (ref) => [rewrite(), useVersion(ref, "deleted")],
        ],
    ])("is the current one for the next command when %s", async (_, current, change) => {
        const ref = freshChat();
        hooks.trigger = change;
        vi.mocked(alertNormal).mockClear();
        await processMultiCommand("/echo {{description}} | /trigger rewrite | /echo {{description}}", ref);
        expect(vi.mocked(alertNormal).mock.calls).toEqual([["old"], [current]]);
    });
});

describe("/trigger on the server", () => {
    it("skips blank resolved /trigger names and continues the pipeline", async () => {
        const ref = freshChat();
        expect(await processMultiCommand("/trigger Setup | /trigger {{pipe}} | /pass [{{slot}}]", ref)).toBe("[]");
        hooks.input = async () => "  ";
        expect(await processMultiCommand("/input Choose a trigger | /trigger", ref)).toBeUndefined();
        expect(await processMultiCommand('/pass " Next " | /trigger', ref)).toBeUndefined();
        expect(hooks.serverRuns.map(({ name }) => name)).toEqual(["Setup", " Next "]);
    });

    it("feeds an empty string to the following command's placeholders or omitted argument", async () => {
        const ref = freshChat();
        await processMultiCommand("/trigger greet | /send a{{pipe}}b{{slot}}c", ref);
        expect.soft(texts(ref).at(-1)).toBe("abc");
        expect(await processMultiCommand("/trigger greet | /getvar key=missing", ref)).toBe("null");
    });

    it("runs on the server with the CBS'd name, and answers undefined", async () => {
        const ref = freshChat();
        expect(await processMultiCommand("/trigger {{chat}} greet")).toBeUndefined();
        expect(hooks.serverRuns).toEqual([
            { char: expect.objectContaining({ chaId: "c" }), name: `${ref.chatId} greet`, ref },
        ]);
        expect(texts(ref)).toEqual(["A", "B", "C", "D"]);
        expect(commit().work.groups).toEqual([]);
    });

    it("runs on the server for a line given its chat and for a line on the selected chat alike (there is no browser path)", async () => {
        const ref = freshChat();
        await processMultiCommand("/trigger greet", ref);
        await processMultiCommand("/trigger greet");
        expect(hooks.serverRuns).toEqual([
            { char: expect.objectContaining({ chaId: "c" }), name: "greet", ref },
            { char: expect.objectContaining({ chaId: "c" }), name: "greet", ref },
        ]);
        expect(texts(ref)).toEqual(["A", "B", "C", "D"]);
        expect(commit().work.groups).toEqual([]);
    });
});
