// @vitest-environment happy-dom

import type { Chat } from "../../../shared/database";
import { expect, it, vi } from "vitest";
import { language } from "src/lang";
import type { DraftJournal } from "src/ts/storage/draftJournal";
import {
    a,
    drive,
    flushSync,
    loreJobs,
    mount,
    mountComposer,
    mountHookComposer,
    selectChat,
    setupComposerTests,
    unmount,
    until,
} from "./tests/defaultChatScreenHarness";

const { io, transcript, authFetch, tts } = await vi.hoisted(async () =>
    (await import("./tests/defaultChatScreenHarness")).createComposerMocks(vi),
);

vi.mock("src/ts/process/tts", () => tts);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: io.confirm,
        alertError: io.alertError,
    }),
);
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch }),
);
vi.mock("src/ts/util", async (original) => ({
    ...(await original<typeof import("src/ts/util")>()),
    selectMultipleFileHandles: io.selectFiles,
}));
vi.mock("src/ts/plugins/plugins.svelte", async () =>
    (await import("src/ts/plugins/tests/pluginsMock")).createPluginLoaderMock(),
);

setupComposerTests(io, transcript);

// Text typed into the message box and not sent yet, or whose send failed: it must survive the visits that close
// the chat screen (Settings, the character grid), a reload, and what another window does with the same text.

it("keeps unsent text through a Settings visit while the browser stores no drafts", async () => {
    const ui = await mountComposer();
    vi.spyOn(ui.journal, "putComposer").mockResolvedValue("failed");
    ui.type("Only on this page");
    // Settings and the character grid unmount the chat screen.
    await ui.remount();
    expect(ui.input().value).toBe("Only on this page");
    selectChat("c", "b");
    flushSync();
    await until(() => ui.input().value === "B from a previous page");
    await ui.remount();
    selectChat("c", "a");
    flushSync();
    expect(ui.input().value).toBe("Only on this page");
});

/** Another window of this browser, at the level of the rows both windows share. */
async function inAnotherWindow(act: (journal: DraftJournal) => Promise<unknown>) {
    const { createDraftJournal } = await import("src/ts/storage/draftJournal");
    const session = new Map<string, string>();
    const journal = createDraftJournal({
        storage: () =>
            ({
                getItem: (key: string) => session.get(key) ?? null,
                setItem: (key: string, value: string) => void session.set(key, value),
            }) as unknown as Storage,
    });
    expect(await drive(journal.start())).toBe(true);
    await act(journal);
    await drive(journal.close());
}

it.each([
    ["went on with it", "First sentence. And a second one."],
    ["sent it", ""],
])("shows what is stored after a Settings visit when another window %s", async (action, left) => {
    const ui = await mountComposer();
    ui.type("First sentence.");
    ui.hide();
    const stored = (await drive(ui.journal.readComposer(a)))!;
    expect(stored).toMatchObject({ input: "First sentence." });
    selectChat("c", "b");
    flushSync();
    await until(() => ui.input().value === "B from a previous page");
    // Settings and the character grid unmount the chat screen.
    await ui.remount();
    await until(() => ui.input().value === "B from a previous page");
    const { writerId, writerVersion, ...value } = stored;
    await inAnotherWindow(async (journal) => {
        if (action === "went on with it") {
            const longer = { ...value, input: left, writerId: "another-window", writerVersion: 1 };
            await drive(journal.putComposer(a, longer));
            return;
        }
        const send = { ...value, state: "sending" as const, userMessageId: "sent-there" };
        const shown = { writerId: writerId!, writerVersion: writerVersion! };
        await drive(journal.putComposerSend(a, send, undefined, shown));
        await drive(journal.settleComposerSend(a, "sent-there"));
    });
    selectChat("c", "a");
    flushSync();
    // The page's own copy shows until the stored text was read again.
    expect(ui.input().value).toBe("First sentence.");
    await until(() => ui.input().value === left);
    ui.type(`${left} Written here.`);
    ui.hide();
    expect(await drive(ui.journal.readComposer(a))).toMatchObject({ input: `${left} Written here.` });
    expect(await drive(ui.journal.listDrafts())).toEqual([]);
});

it("offers the saved message for review when something was typed before it came back", async () => {
    const ui = await mountComposer();
    selectChat("c", "b");
    flushSync();
    await until(() => ui.input().value === "B from a previous page");
    const saved = { input: "Saved before the reload", translate: "", files: [], userMessageId: "unconfirmed" };
    await drive(ui.journal.putComposer(a, saved));
    const asked = vi
        .spyOn(await import("src/ts/storage/chatStore.svelte"), "loadChatMessageRows")
        .mockImplementation(() => new Promise(() => {}));
    const { recoveryDrafts } = await import("src/ts/storage/recoveryDrafts.svelte");
    const { default: ReloadNotice } = await import("../Others/ReloadNotice.svelte");
    const notice = mount(ReloadNotice, { target: ui.target });
    const button = (label: string) =>
        [...ui.target.querySelectorAll("button")].find((node) => node.textContent.trim() === label);
    try {
        selectChat("c", "a");
        flushSync();
        await until(() => asked.mock.calls.length > 0);
        expect(ui.input().value).toBe("");
        ui.type("Typed before it was back");
        await until(() => button(language.recoveryDrafts.review) !== undefined);
        expect(ui.input().value).toBe("Typed before it was back");
        ui.click(button(language.recoveryDrafts.review)!);
        await until(() => button(language.apply)?.disabled === false);
        expect(ui.target.querySelector('[role="dialog"] li')?.textContent).toContain(saved.input);
        ui.type("");
        ui.click(button(language.apply)!);
        await until(() => !recoveryDrafts.isOpen);
        expect(ui.input().value).toBe(saved.input);
        expect(await drive(ui.journal.readComposer(a))).toMatchObject(saved);
    } finally {
        await unmount(notice);
    }
});

it("keeps a new original through a Settings visit when the failed draft send had arrived after all", async () => {
    const ui = await mountHookComposer();
    const [reviewed, next] = ["Reviewed text", "Original of the next message"];
    ui.enter(ui.input(), "First original");
    ui.enter(ui.draft()!, reviewed);
    io.createJob.mockRejectedValueOnce(new Error("create answer lost"));
    ui.click(ui.sendDraft());
    await until(() => ui.draft()?.value === reviewed && !ui.sendDraft().disabled);
    ui.enter(ui.input(), next);
    const { userMessageId } = io.createJob.mock.calls[0][0].context;
    const jobs = await loreJobs();
    const current = JSON.parse(JSON.stringify(jobs.chat.findChat({ chaId: "c", chatId: "a" }))) as Chat;
    current.message.push({ role: "user", data: reviewed, chatId: userMessageId });
    const revision = `${io.server!.epoch}:1:1`;
    jobs.chat.acceptRemoteChat({ characterId: "c", id: "a", revision, data: current });
    flushSync();
    await ui.remount();
    await until(() => ui.draft()?.value === "");
    expect(ui.input().value).toBe(next);
    const stored = await drive(ui.journal.readComposer(a));
    expect(stored).toMatchObject({ input: next });
    expect(stored).not.toHaveProperty("userMessageId");
});
