// @vitest-environment happy-dom
import { chatWindowFixture } from "src/ts/storage/tests/chatWindowFixture";
import * as tokenizer from "src/ts/tokenizer";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
import { language } from "src/lang";
import { alertError, alertMd } from "src/ts/alert";
import {
    applyServerGeneration,
    endServerJob,
    findChat,
    selectChat,
    setChatMeta,
} from "src/ts/storage/chatStore.svelte";
import * as serverAuth from "src/ts/storage/serverAuth";
import { selectCharacter, selectPersona } from "src/ts/storage/selection.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import DevTool from "./DevTool.svelte";

vi.mock("src/ts/plugins/plugins.svelte", async () =>
    (await import("src/ts/plugins/tests/pluginsMock")).createPluginLoaderMock(),
);

const mocks = vi.hoisted(() => ({
    serverSend: vi.fn<typeof import("src/ts/process/serverGeneration").sendChatOnServer>(),
}));
vi.mock("src/ts/process/serverGeneration", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/process/serverGeneration")>()),
    sendChatOnServer: mocks.serverSend,
}));
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

let component: ReturnType<typeof mount> | undefined;
let target: HTMLDivElement | undefined;
afterEach(async () => {
    if (component) await unmount(component);
    target?.remove();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.restoreAllMocks();
});

it("renders instruct preview with the starting chat's character and user after switching chats", async () => {
    vi.useFakeTimers();
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "c1",
                type: "character",
                name: "Luna",
                chats: [{ id: "k1", name: "First chat", bindedPersona: "p1", message: [] }],
            },
            {
                chaId: "c2",
                type: "character",
                name: "Sol",
                chats: [{ id: "k2", name: "Second chat", bindedPersona: "p2", message: [] }],
            },
        ],
        personas: [
            { id: "p1", name: "Alice", icon: "", note: "", personaPrompt: "" },
            { id: "p2", name: "Bob", icon: "", note: "", personaPrompt: "" },
        ],
    });
    // The tab's persona differs from the first chat's binding.
    selectPersona("p2");
    selectCharacter("c1");
    selectChat("c1", "k1");

    type ServerResult = Awaited<ReturnType<typeof mocks.serverSend>>;
    let complete!: (result: ServerResult) => void;
    mocks.serverSend.mockReturnValue(new Promise<ServerResult>((resolve) => (complete = resolve)));

    target = document.createElement("div");
    document.body.append(target);
    component = mount(DevTool, { target });
    flushSync();
    [...target.querySelectorAll("button")].find((button) => button.textContent.trim() === "Preview Prompt")!.click();
    flushSync();
    const select = (option: string, value: string) => {
        const input = [...target!.querySelectorAll("select")].find((input) =>
            [...input.options].some((item) => item.value === option),
        )!;
        changeSelect(input, value);
        flushSync();
    };
    select("instruct", "instruct");
    select("jinja", "jinja");
    const template = target.querySelector("textarea")!;
    template.value = "{{ risu_char }} speaks to {{ risu_user }}: {{ messages[0]['content'] }}";
    template.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    [...target.querySelectorAll("button")].find((button) => button.textContent.trim() === "Run")!.click();
    expect(mocks.serverSend).toHaveBeenCalledExactlyOnceWith({
        preview: true,
        target: { chaId: "c1", chatId: "k1" },
    });
    expect(alertMd).not.toHaveBeenCalled();

    selectCharacter("c2");
    selectChat("c2", "k2");
    flushSync();
    complete({
        ok: true,
        outcome: "started",
        settled: true,
        result: { messages: [{ role: "user", content: "Hello." }], context: undefined },
    });
    await vi.advanceTimersByTimeAsync(0);
    flushSync();

    await vi.dynamicImportSettled();
    expect(alertMd).toHaveBeenCalledExactlyOnceWith("### Instruction\n```\nLuna speaks to Alice: Hello.\n```\n");
});

function renderAutopilot() {
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "c1",
                type: "character",
                name: "Luna",
                chats: [
                    {
                        id: "k1",
                        name: "Chat",
                        message: [],
                        promptPresetId: "fixture-preset",
                        modelPresetId: "fixture-preset",
                        bindedPersona: "p1",
                    },
                ],
            },
        ],
        botPresets: [{ id: "fixture-preset", name: "Prompt" }],
        personas: [{ id: "p1", name: "Alice" }],
    });
    selectCharacter("c1");
    selectChat("c1", "k1");
    const ref = { chaId: "c1", chatId: "k1" };

    target = document.createElement("div");
    document.body.append(target);
    component = mount(DevTool, { target });
    flushSync();
    [...target.querySelectorAll("button")].find((button) => button.textContent.trim() === "Autopilot")!.click();
    flushSync();
    const plus = target.querySelector(".lucide-plus")!.closest("button")!;
    plus.click();
    plus.click();
    flushSync();
    const lines = [...target.querySelectorAll("textarea")];
    expect(lines).toHaveLength(2);
    for (const [index, text] of ["hello", "again"].entries()) {
        lines[index].value = text;
        lines[index].dispatchEvent(new Event("input", { bubbles: true }));
    }
    flushSync();
    const run = () =>
        [...target!.querySelectorAll("button")].find((button) => button.textContent.trim() === "Run")!.click();
    return { ref, run };
}

it("autopilot appends nothing while the chat has orphaned lore overrides, and checks again before each line", async () => {
    const { ref, run } = renderAutopilot();
    // An override whose owner entry is gone (the character has no lore).
    setChatMeta(ref, {
        loreOverrides: [{ entry: { id: "gone", key: "", comment: "Gone entry", content: "" }, off: false }],
    });
    mocks.serverSend.mockResolvedValue({ ok: true, outcome: "started", settled: true });

    run();
    await vi.waitFor(() => expect(alertError).toHaveBeenCalledTimes(1));
    expect(vi.mocked(alertError).mock.calls[0][0]).toContain("Gone entry");
    expect(findChat(ref)!.message).toEqual([]);
    expect(mocks.serverSend).not.toHaveBeenCalled();

    // Without the orphan the run appends its first line; an orphan made during that line's send
    // refuses the second before it is appended.
    setChatMeta(ref, { loreOverrides: [] });
    mocks.serverSend.mockImplementationOnce(async () => {
        setChatMeta(ref, {
            loreOverrides: [{ entry: { id: "gone", key: "", comment: "Gone entry", content: "" }, off: false }],
        });
        return { ok: true, outcome: "started", settled: true };
    });
    run();
    await vi.waitFor(() => expect(alertError).toHaveBeenCalledTimes(2));
    expect(mocks.serverSend).toHaveBeenCalledTimes(1);
    expect(findChat(ref)!.message.map((message) => message.data)).toEqual(["hello"]);
});

it.each([
    { line: "first", sent: [] },
    { line: "second", sent: ["hello"] },
])("autopilot refuses to append the $line line while the binding is pending review", async ({ line, sent }) => {
    vi.useFakeTimers();
    const { ref, run } = renderAutopilot();
    mocks.serverSend.mockReset().mockResolvedValue({ ok: true, outcome: "started", settled: true });
    if (line === "first") {
        setChatMeta(ref, { bindingReview: true });
    } else {
        mocks.serverSend.mockImplementationOnce(async () => {
            setChatMeta(ref, { bindingReview: true });
            return { ok: true, outcome: "started", settled: true };
        });
    }

    run();
    await vi.advanceTimersByTimeAsync(0);

    expect(findChat(ref)!.message.map((message) => message.data)).toEqual(sent);
    expect(mocks.serverSend).toHaveBeenCalledTimes(sent.length);
    expect(alertError).toHaveBeenCalledExactlyOnceWith(
        `${language.chatBinding.refused}\n${language.chatBinding.review}`,
    );
});

function installTokenChat() {
    vi.useFakeTimers();
    vi.spyOn(tokenizer, "getCharToken").mockResolvedValue({ persistant: 0, dynamic: 0 });
    installFlatDatabaseWithChats({
        useTokenizerCaching: true,
        characters: [
            {
                chaId: "c",
                type: "character",
                name: "C",
                chats: [
                    {
                        id: "k",
                        name: "K",
                        message: [
                            { chatId: "a", role: "user", data: "A" },
                            { chatId: "b", role: "char", data: "B" },
                        ],
                    },
                ],
            },
        ],
    });
    selectCharacter("c");
    selectChat("c", "k");
    return { chaId: "c", chatId: "k" };
}

function openTokens() {
    target = document.createElement("div");
    document.body.append(target);
    component = mount(DevTool, { target });
    flushSync();
    [...target.querySelectorAll("button")].find((button) => button.textContent.trim() === "Tokens")!.click();
    flushSync();
}

it("counts a streamed reply once after it settles without posting partial replies", async () => {
    const ref = installTokenChat();
    const count = vi.spyOn(tokenizer, "getChatToken");
    const batches: string[][] = [];
    vi.spyOn(serverAuth, "authFetch").mockImplementation(async (path, init) => {
        expect(path).toBe("/api/tokens/count");
        const { texts } = JSON.parse(String(init?.body)) as { texts: string[] };
        batches.push(texts);
        return Response.json({ counts: texts.map((text) => text.length) });
    });
    openTokens();
    await vi.advanceTimersByTimeAsync(0);
    expect(target.textContent).toContain("2 Tokens");
    expect(batches).toEqual([["A", "B"]]);
    batches.length = 0;
    count.mockClear();

    const update = { jobId: "job", messageId: "b", generationId: "generation" };
    for (const [seq, text] of ["Br", "Bri", "Brig", "Bright"].entries()) {
        applyServerGeneration(ref, { ...update, text, seq });
        vi.advanceTimersToNextFrame();
        flushSync();
        await vi.advanceTimersByTimeAsync(0);
        expect(findChat(ref).message[1].data).toBe(text);
    }
    expect.soft(count).not.toHaveBeenCalled();
    expect.soft(batches).toEqual([]);
    expect.soft(target.textContent).toContain(language.streaming);
    endServerJob(update.jobId);
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    expect(count).toHaveBeenCalledTimes(1);
    expect(batches).toEqual([["Bright"]]);
    expect(target.textContent).toContain("7 Tokens");
});

it("labels token counts as loaded messages for either partial window and as current chat once complete", async () => {
    const ref = installTokenChat();
    vi.spyOn(tokenizer, "getChatToken").mockResolvedValue(17);
    const fixture = chatWindowFixture(ref);
    await fixture.page(1, 1);
    openTokens();
    expect(target.textContent).toContain(language.loadedChatWindow);
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(target.textContent).toContain("17 Tokens");
    expect(target.textContent).not.toContain(language.currentChat);
    await fixture.page(0, 1);
    flushSync();
    expect(target.textContent).toContain(language.loadedChatWindow);
    await fixture.page(0, 2);
    flushSync();
    expect(target.textContent).toContain(language.currentChat);
    expect(target.textContent).not.toContain(language.loadedChatWindow);
});

it("autopilot refuses before appending while a plugin is off here", async () => {
    vi.useFakeTimers();
    const { ref, run } = renderAutopilot();
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { pluginFixture } = await import("src/ts/plugins/tests/pluginsMock");
    const device = await import("src/ts/plugins/devicePlugins");
    settings.plugins = [pluginFixture("notes")];
    await device.setPluginOffHere("notes", true);
    mocks.serverSend.mockReset().mockResolvedValue({ ok: true, outcome: "started", settled: true });
    try {
        run();
        await vi.advanceTimersByTimeAsync(0);
        expect(findChat(ref)!.message).toEqual([]);
        expect(mocks.serverSend).not.toHaveBeenCalled();
        expect(alertError).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining("notes is turned off on this device"),
        );
    } finally {
        await device.setPluginOffHere("notes", false);
    }
});

it("puts one literal plugin warning above the DevTool preview only while withheld", async () => {
    vi.useFakeTimers();
    renderAutopilot();
    [...target!.querySelectorAll("button")].find((button) => button.textContent.trim() === "Autopilot")!.click();
    flushSync();
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    const { pluginFixture } = await import("src/ts/plugins/tests/pluginsMock");
    const device = await import("src/ts/plugins/devicePlugins");
    const { ParseMarkdown } = await import("src/ts/parser/parser.svelte");
    const name = "**Notes** [link](https://example.com) <b>literal</b>";
    settings.plugins = [pluginFixture(name)];
    [...target!.querySelectorAll("button")].find((button) => button.textContent.trim() === "Preview Prompt")!.click();
    flushSync();
    mocks.serverSend.mockReset().mockResolvedValue({
        ok: true,
        outcome: "started",
        settled: true,
        result: { messages: [{ role: "user", content: "Preview body" }] },
    });
    try {
        for (const withheld of [true, false]) {
            await device.setPluginOffHere(name, withheld);
            vi.mocked(alertMd).mockClear();
            [...target!.querySelectorAll("button")].find((button) => button.textContent.trim() === "Run")!.click();
            await vi.advanceTimersByTimeAsync(0);
            await vi.dynamicImportSettled();
            expect(alertMd).toHaveBeenCalledOnce();
            const html = document.createElement("div");
            html.innerHTML = await ParseMarkdown(vi.mocked(alertMd).mock.calls[0][0]);
            expect(html.textContent).toContain("Preview body");
            if (withheld) {
                expect(html.firstElementChild?.textContent).toContain(name);
                expect(html.textContent!.split(name)).toHaveLength(2);
                expect(html.firstElementChild!.querySelector("strong,a,b")).toBeNull();
            } else expect(html.textContent).not.toContain("turned off on this device");
        }
    } finally {
        await device.setPluginOffHere(name, false);
    }
});

it("drops a stale lorebook preview result when a newer preview finishes first", async () => {
    installFlatDatabaseWithChats({
        characters: [{ chaId: "c", type: "character", name: "C", chats: [{ id: "k", name: "K", message: [] }] }],
    });
    selectCharacter("c");
    selectChat("c", "k");
    const lorebook = await import("src/ts/process/lorebook.svelte");
    type LoreResult = Awaited<ReturnType<typeof lorebook.loadLoreBookV3Prompt>>;
    const pending: ((result: LoreResult) => void)[] = [];
    vi.spyOn(lorebook, "loadLoreBookV3Prompt").mockImplementation(
        () => new Promise<LoreResult>((resolve) => pending.push(resolve)),
    );

    target = document.createElement("div");
    document.body.append(target);
    component = mount(DevTool, { target });
    flushSync();
    [...target.querySelectorAll("button")].find((button) => button.textContent.trim() === "Preview Lorebook")!.click();
    flushSync();

    const testLore = [...target.querySelectorAll("button")].find(
        (button) => button.textContent.trim() === "Test Lore",
    )!;
    const matchSources = [...target.querySelectorAll("button")].find(
        (button) => button.textContent.trim() === "Match Sources",
    )!;
    testLore.click();
    matchSources.click();
    expect(pending).toHaveLength(2);

    // Second request finishes first and displays; stale first request finishing later is ignored.
    pending[1]({
        actives: [],
        matchLog: [{ activated: "k2", source: "latest-source" }],
    } as unknown as LoreResult);
    await Promise.resolve();
    await Promise.resolve();
    expect(alertMd).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("latest-source"));

    pending[0]({
        actives: [{ source: "stale-source", prompt: "stale-prompt" }],
        matchLog: [],
    } as unknown as LoreResult);
    await Promise.resolve();
    await Promise.resolve();
    expect(alertMd).toHaveBeenCalledTimes(1);
});

it.each(["before the pane shows the next chat", "as the browser removes the focused control"])(
    "saves a variable edit to the chat it was begun in when it is committed %s",
    (moment) => {
        const stored = { count: 1, mood: "calm" };
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "c",
                    type: "character",
                    name: "C",
                    chats: ["k", "j"].map((id) => ({ id, name: id, message: [], scriptstate: { ...stored } })),
                },
            ],
        });
        selectCharacter("c");
        selectChat("c", "k");
        target = document.createElement("div");
        document.body.append(target);
        component = mount(DevTool, { target });
        flushSync();
        [...target.querySelectorAll("button")].find((button) => button.textContent.trim() === "Variables")!.click();
        flushSync();
        const controls = () => ({
            count: target!.querySelector<HTMLInputElement>("input[type=number]")!,
            mood: target!.querySelector<HTMLInputElement>("input[type=text]")!,
        });
        const begun = controls();
        begun.mood.focus();
        const commit = () => {
            begun.count.value = "2";
            begun.mood.value = "angry";
            for (const control of Object.values(begun))
                for (const type of ["input", "change"]) control.dispatchEvent(new Event(type, { bubbles: true }));
        };
        if (moment === "before the pane shows the next chat") {
            selectChat("c", "j");
            commit();
        } else {
            // happy-dom fires no event for a control that is removed while it is edited.
            const remove = Element.prototype.remove;
            const committed = new Set<Element>();
            const removal = vi.spyOn(Element.prototype, "remove").mockImplementation(function (this: Element) {
                if (committed.size === 0 && Object.values(begun).some((control) => this.contains(control))) {
                    committed.add(this);
                    commit();
                }
                remove.call(this);
            });
            selectChat("c", "j");
            flushSync();
            removal.mockRestore();
        }
        flushSync();

        expect(findChat({ chaId: "c", chatId: "k" })!.scriptstate).toEqual({ count: 2, mood: "angry" });
        const shown = controls();
        expect([shown.count.value, shown.mood.value]).toEqual(["1", "calm"]);
        // The abandoned controls write nothing to the chat now shown.
        commit();
        expect(findChat({ chaId: "c", chatId: "j" })!.scriptstate).toEqual(stored);
    },
);

it("keeps the autopilot lines and shows an error when an imported .json file is malformed", async () => {
    vi.useFakeTimers();
    renderAutopilot();
    vi.spyOn(await import("src/ts/util"), "selectSingleFile").mockResolvedValue({
        name: "lines.json",
        data: new TextEncoder().encode('["cut off'),
    });
    target!.querySelector(".lucide-hard-drive-upload")!.closest("button")!.click();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(alertError).toHaveBeenCalledOnce();
    expect([...target!.querySelectorAll("textarea")].map((line) => line.value)).toEqual(["hello", "again"]);
});

it("shows the raw body after an error when the previewed request is not JSON", async () => {
    vi.useFakeTimers();
    renderAutopilot();
    mocks.serverSend.mockReset().mockResolvedValue({
        ok: true,
        outcome: "started",
        settled: true,
        result: "model=luna&prompt=Hello",
    });
    const header = (name: string) =>
        [...target!.querySelectorAll("button")].find((button) => button.textContent.trim() === name)!;
    header("Autopilot").click();
    header("Preview Prompt").click();
    flushSync();
    const join = [...target!.querySelectorAll("select")].find((select) =>
        [...select.options].some((option) => option.value === "prompt"),
    )!;
    changeSelect(join, "prompt");
    flushSync();
    header("Run").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(alertError).toHaveBeenCalledOnce();
    expect(alertMd).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("model=luna&prompt=Hello"));
    expect(vi.mocked(alertError).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(alertMd).mock.invocationCallOrder[0],
    );
});
