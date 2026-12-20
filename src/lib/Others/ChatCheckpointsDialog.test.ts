// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import type { Writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckpointKind, CheckpointSummary } from "../../../shared/chatCheckpoints.ts";

type Checkpoints = typeof import("src/ts/checkpoints/chatCheckpoints.svelte");
const mocks = vi.hoisted(() => ({
    list: vi.fn<Checkpoints["listCheckpoints"]>(),
    load: vi.fn<Checkpoints["loadCheckpoint"]>(),
    save: vi.fn<Checkpoints["saveCheckpoint"]>(),
    rename: vi.fn<Checkpoints["renameCheckpoint"]>(),
    remove: vi.fn<Checkpoints["deleteCheckpoint"]>(),
    readPolicy: vi.fn<Checkpoints["readCheckpointPolicy"]>(),
    writePolicy: vi.fn<Checkpoints["writeCheckpointPolicy"]>(),
    confirm: vi.fn<typeof import("src/ts/alert").alertConfirm>(),
    input: vi.fn<typeof import("src/ts/alert").alertInput>(),
    error: vi.fn(),
    normal: vi.fn(),
    stores: { busy: null as Writable<boolean> | null },
}));
vi.mock("src/ts/checkpoints/chatCheckpoints.svelte", async () => {
    const { writable } = await import("svelte/store");
    mocks.stores.busy = writable(false);
    return {
        chatCheckpointsDialog: writable(null),
        checkpointLoadBusy: mocks.stores.busy,
        listCheckpoints: mocks.list,
        loadCheckpoint: mocks.load,
        saveCheckpoint: mocks.save,
        renameCheckpoint: mocks.rename,
        deleteCheckpoint: mocks.remove,
        readCheckpointPolicy: mocks.readPolicy,
        writeCheckpointPolicy: mocks.writePolicy,
    } satisfies Checkpoints;
});
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: mocks.confirm,
        alertInput: mocks.input,
        alertError: mocks.error,
        alertNormal: mocks.normal,
    }),
);
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

import { language } from "src/lang";
import { forgetCharacter, noteRemoteStreaming } from "src/ts/storage/chatStore.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import ChatCheckpointsDialog from "./ChatCheckpointsDialog.svelte";

const ref = { chaId: "c", chatId: "k" };
const close = vi.fn();
const labels = language.chatCheckpoints;
let target: HTMLDivElement;
let mounted: ReturnType<typeof mount>;
let rows: CheckpointSummary[];

function row(kind: CheckpointKind, createdAt: number): CheckpointSummary {
    return {
        id: `${kind}-${createdAt}`,
        name: `${kind} checkpoint ${createdAt}`,
        kind,
        createdAt,
        revision: `row-revision-${createdAt}`,
        userTurns: 3,
        messageCount: 6,
        preview: {
            messages: [{ role: "char", text: "A quiet evening" }],
            summaries: 2,
            loreEntries: 4,
            variables: 1,
        },
    };
}
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}
/** Drain resolved dialog promises and Svelte effects without a timer or polling deadline. */
async function settle() {
    for (let i = 0; i < 12; i++) await tick();
    flushSync();
}
function button(label: string) {
    const found = [...target.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.getAttribute("aria-label") === label || button.textContent?.trim() === label,
    );
    expect(found, `Button ${label}`).toBeDefined();
    return found!;
}
function select(checkpoint: CheckpointSummary) {
    const name = [...target.querySelectorAll("button span")].find((node) => node.textContent === checkpoint.name)!;
    expect(name).toBeDefined();
    name.closest("button")!.click();
    flushSync();
}
async function render() {
    mounted = mount(ChatCheckpointsDialog, { target, props: { chatRef: ref, close } });
    flushSync();
    await settle();
}

beforeEach(() => {
    vi.resetAllMocks();
    mocks.stores.busy!.set(false);
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "c",
                name: "Character",
                chats: [{ id: "k", name: "Story", message: [], note: "", localLore: [] }],
            },
        ],
    });
    // The list endpoint promises newest first; kinds are deliberately interleaved.
    rows = [
        row("auto", 6000),
        row("manual", 5000),
        row("safety", 4000),
        row("manual", 3000),
        row("safety", 2000),
        row("auto", 1000),
    ];
    mocks.list.mockResolvedValue({ status: "ok", checkpoints: rows });
    mocks.readPolicy.mockResolvedValue({ status: "available", policy: null });
    mocks.confirm.mockResolvedValue(true);
    mocks.load.mockResolvedValue({ status: "loaded", chatRevision: "loaded-revision", safety: null });
    mocks.remove.mockResolvedValue({ status: "ok" });
    target = document.createElement("div");
    document.body.appendChild(target);
});
afterEach(async () => {
    if (mounted) await unmount(mounted);
    // A held revision from a load confirmation can make the next chat's trash notice look stale.
    forgetCharacter(ref.chaId);
    target.remove();
    mocks.stores.busy!.set(false);
});

describe("checkpoint action refreshes", () => {
    it("reads neither list nor policy after cancelled prompts or a chat removed during a prompt", async () => {
        await render();
        for (const gone of [false, true]) {
            for (const label of [labels.saveAs, labels.load, labels.rename, labels.delete]) {
                installFlatDatabaseWithChats({
                    characters: [
                        {
                            chaId: "c",
                            name: "Character",
                            chats: [{ id: "k", name: "Story", message: [], note: "", localLore: [] }],
                        },
                    ],
                });
                await settle();
                select(rows[1]);
                const input = deferred<string>();
                const confirm = deferred<boolean>();
                mocks.input.mockReturnValueOnce(input.promise);
                mocks.confirm.mockReturnValueOnce(confirm.promise);
                mocks.list.mockClear();
                mocks.readPolicy.mockClear();
                button(label).click();
                await settle();
                expect(
                    label === labels.saveAs || label === labels.rename ? mocks.input : mocks.confirm,
                ).toHaveBeenCalledTimes(1);
                if (gone) installFlatDatabaseWithChats({ characters: [] });
                input.resolve(gone ? "Accepted name" : "");
                confirm.resolve(gone);
                await settle();
                expect(mocks.list, label).not.toHaveBeenCalled();
                expect(mocks.readPolicy, label).not.toHaveBeenCalled();
                expect(mocks.save).not.toHaveBeenCalled();
                expect(mocks.load).not.toHaveBeenCalled();
                expect(mocks.rename).not.toHaveBeenCalled();
                expect(mocks.remove).not.toHaveBeenCalled();
                mocks.input.mockReset();
                mocks.confirm.mockReset();
            }
        }
    });

    it("reads neither list nor policy when the changed-chat confirmation is cancelled", async () => {
        const { acceptRemoteChat, assembleChats, seedChats } = await import("src/ts/storage/chatStore.svelte");
        const revision = "00000000-0000-4000-8000-000000000000:1:1";
        const data = { id: "k", name: "Story", message: [], note: "", localLore: [] };
        assembleChats(
            [{ chaId: "c" }],
            [{ characterId: "c", id: "k", revision, trashedAt: null, data }],
            [{ characterId: "c", revision, ids: ["k"] }],
        );
        seedChats([{ characterId: "c", id: "k", revision }], [{ characterId: "c", revision, ids: ["k"] }]);
        const first = deferred<boolean>();
        mocks.confirm.mockReturnValueOnce(first.promise).mockResolvedValueOnce(false);
        await render();
        select(rows[1]);
        mocks.list.mockClear();
        mocks.readPolicy.mockClear();
        button(labels.load).click();
        await settle();
        acceptRemoteChat({
            characterId: "c",
            id: "k",
            revision: "00000000-0000-4000-8000-000000000000:1:2",
            trashedAt: null,
            data,
        });
        first.resolve(true);
        await settle();
        expect(mocks.confirm).toHaveBeenNthCalledWith(2, labels.loadChangedConfirm(rows[1].name));
        expect(mocks.load).not.toHaveBeenCalled();
        expect(mocks.list).not.toHaveBeenCalled();
        expect(mocks.readPolicy).not.toHaveBeenCalled();
    });

    it("refreshes the displayed checkpoints and policy after every result and thrown action", async () => {
        await render();
        mocks.input.mockResolvedValue("Saved name");
        mocks.save.mockResolvedValue({ status: "ok", checkpoint: rows[1] });
        const answers: (Awaited<ReturnType<Checkpoints["loadCheckpoint"]>> | Error)[] = [
            { status: "not-sent", reason: "busy" },
            { status: "error", reason: "request" },
            { status: "unknown" },
            { status: "refresh-pending", chatRevision: null, safety: null },
            { status: "loaded", chatRevision: "loaded", safety: null },
            new Error("Connection lost"),
        ];
        for (const answer of [null, ...answers]) {
            const refreshed = {
                ...rows[1],
                name: `Server row ${(answer instanceof Error ? "throw" : answer?.status) ?? "ok"}`,
            };
            mocks.list.mockClear().mockResolvedValue({ status: "ok", checkpoints: [refreshed] });
            mocks.readPolicy
                .mockClear()
                .mockResolvedValue({ status: "available", policy: { autoEvery: 7, autoKeep: 9 } });
            if (answer instanceof Error) mocks.load.mockRejectedValueOnce(answer);
            else if (answer) mocks.load.mockResolvedValueOnce(answer);
            if (answer) select(rows[1]);
            button(answer ? labels.load : labels.saveAs).click();
            await settle();
            expect(mocks.list).toHaveBeenCalledExactlyOnceWith(ref);
            expect(mocks.readPolicy).toHaveBeenCalledExactlyOnceWith(ref);
            expect(target.textContent).toContain(refreshed.name);
            expect(target.querySelector<HTMLInputElement>("#checkpoint-auto-every")?.value).toBe("7");
            rows[1] = refreshed;
        }
    });
});

describe("checkpoint dialog", () => {
    it("keeps a restored checkpoint selectable when its timestamp exceeds the Date range", async () => {
        const restored = row("manual", Number.MAX_SAFE_INTEGER);
        rows.unshift(restored);
        await render();
        expect([...target.querySelectorAll("time")].map((item) => item.getAttribute("datetime"))).toContain(
            new Date(5000).toISOString(),
        );
        expect(target.querySelectorAll("time")).toHaveLength(rows.length - 1);
        select(restored);
        button(labels.load).click();
        await settle();
        expect(mocks.load).toHaveBeenCalledExactlyOnceWith(ref, restored.id);
    });

    it("keeps Save and Load from opening prompts while the chat generates and restores both on release", async () => {
        mocks.input.mockResolvedValue("");
        mocks.confirm.mockResolvedValue(false);
        await render();
        select(rows[1]);
        const actions = [
            { label: labels.saveAs, prompt: mocks.input },
            { label: labels.load, prompt: mocks.confirm },
        ];
        for (const { label } of actions) expect(button(label).disabled).toBe(false);
        const stream = { characterId: ref.chaId, id: ref.chatId };
        noteRemoteStreaming([{ ...stream, streaming: [{ messageId: "reply", generationId: "reply-job", seq: 0 }] }]);
        flushSync();
        try {
            for (const { label, prompt } of actions) {
                expect.soft(button(label).disabled, label).toBe(true);
                button(label).click();
                await settle();
                expect.soft(prompt, label).not.toHaveBeenCalled();
                prompt.mockClear();
            }
            expect(mocks.save).not.toHaveBeenCalled();
            expect(mocks.load).not.toHaveBeenCalled();
        } finally {
            noteRemoteStreaming([{ ...stream, streaming: [] }]);
            flushSync();
        }
        mocks.input.mockResolvedValue("Saved after the reply");
        mocks.save.mockResolvedValue({ status: "ok", checkpoint: rows[1] });
        mocks.confirm.mockResolvedValue(true);
        for (const { label, prompt } of actions) {
            expect(button(label).disabled).toBe(false);
            button(label).click();
            await settle();
            expect(prompt, label).toHaveBeenCalledTimes(1);
        }
        expect(mocks.save).toHaveBeenCalledExactlyOnceWith(ref, "Saved after the reply");
        expect(mocks.load).toHaveBeenCalledExactlyOnceWith(ref, rows[1].id);
    });

    it("groups checkpoints as manual, auto and safety and keeps newest first within each group", async () => {
        await render();
        expect(mocks.list).toHaveBeenCalledExactlyOnceWith(ref);
        const groups = [...target.querySelectorAll("section")].filter((section) => section.querySelector("ul"));
        expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
            labels.kinds.manual,
            labels.kinds.auto,
            labels.kinds.safety,
        ]);
        expect(
            groups.map((group) =>
                [...group.querySelectorAll("li button span:first-child")].map((node) => node.textContent),
            ),
        ).toEqual([
            [rows[1].name, rows[3].name],
            [rows[0].name, rows[5].name],
            [rows[2].name, rows[4].name],
        ]);
        expect(groups[0].textContent).toContain(labels.counts(3, 6));
    });

    it("shows the selected preview as literal text without creating markup elements", async () => {
        const text = '<b>x</b><img src=x onerror="globalThis.previewExecuted=true">';
        rows[1].preview.messages = [
            { role: "user", text },
            { role: "char", text: "The next line" },
        ];
        await render();
        select(rows[1]);
        const preview = [...target.querySelectorAll("section")].find(
            (section) => section.getAttribute("aria-label") === labels.preview,
        )!;
        expect(preview.textContent).toContain(text);
        expect(preview.textContent).toContain("The next line");
        expect(preview.textContent).toContain(labels.previewCounts(2, 4, 1));
        expect(preview.querySelector("b, img, script")).toBeNull();
    });

    it("asks before loading, loads once and keeps every control modal while the answer is pending", async () => {
        const confirmation = deferred<boolean>();
        const answer = deferred<Awaited<ReturnType<Checkpoints["loadCheckpoint"]>>>();
        mocks.confirm.mockReturnValueOnce(confirmation.promise);
        mocks.load.mockImplementation(async () => {
            mocks.stores.busy!.set(true);
            try {
                return await answer.promise;
            } finally {
                mocks.stores.busy!.set(false);
            }
        });
        await render();
        select(rows[1]);
        button(labels.load).click();
        await settle();
        expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(labels.loadConfirm(rows[1].name));
        expect(mocks.load).not.toHaveBeenCalled();
        confirmation.resolve(true);
        await settle();
        expect(mocks.load).toHaveBeenCalledExactlyOnceWith(ref, rows[1].id);
        // The chat held no revision before or after the answer, so nothing changed to ask about.
        expect(mocks.confirm).toHaveBeenCalledTimes(1);
        const dialog = target.querySelector('[role="dialog"]')!;
        expect(dialog.getAttribute("aria-modal")).toBe("true");
        expect(dialog.getAttribute("aria-busy")).toBe("true");
        for (const control of dialog.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>(
            "button, input, select",
        )) {
            expect(control.disabled).toBe(true);
        }
        button(labels.load).click();
        button(labels.close).click();
        expect(close).not.toHaveBeenCalled();
        answer.resolve({ status: "loaded", chatRevision: "loaded-revision", safety: null });
        await settle();
        expect(mocks.load).toHaveBeenCalledTimes(1);
        expect(mocks.normal).toHaveBeenCalledWith(labels.loaded);
        expect(button(labels.close).disabled).toBe(false);
    });

    it("sends the selected row revision on rename and delete and re-reads a stale row", async () => {
        const selected = rows[1];
        const renamedElsewhere = { ...selected, name: "New server name", revision: "new-row-revision" };
        mocks.input.mockResolvedValue("My rename");
        mocks.rename.mockResolvedValue({ status: "error", reason: "conflict" });
        mocks.list
            .mockResolvedValueOnce({ status: "ok", checkpoints: rows })
            .mockResolvedValue({ status: "ok", checkpoints: [renamedElsewhere] });
        await render();
        select(selected);
        button(labels.rename).click();
        await settle();
        expect(mocks.rename).toHaveBeenCalledExactlyOnceWith(
            ref,
            expect.objectContaining({ id: selected.id, revision: selected.revision }),
            "My rename",
        );
        expect(mocks.error).toHaveBeenCalledWith(labels.errors.conflict);
        expect(target.textContent).toContain(renamedElsewhere.name);
        button(labels.delete).click();
        await settle();
        expect(mocks.confirm).toHaveBeenCalledWith(labels.deleteConfirm(renamedElsewhere.name));
        expect(mocks.remove).toHaveBeenCalledExactlyOnceWith(
            ref,
            expect.objectContaining({ id: selected.id, revision: renamedElsewhere.revision }),
        );
        expect(mocks.list).toHaveBeenCalledTimes(3);
    });

    it("alerts on a refused load and leaves the dialog open", async () => {
        mocks.load.mockResolvedValue({ status: "error", reason: "conflict" });
        await render();
        select(rows[1]);
        button(labels.load).click();
        await settle();
        expect(mocks.error).toHaveBeenCalledExactlyOnceWith(labels.errors.conflict);
        expect(mocks.normal).not.toHaveBeenCalled();
        expect(close).not.toHaveBeenCalled();
        expect(target.querySelector('[role="dialog"]')).not.toBeNull();
        expect(button(labels.load).disabled).toBe(false);
        expect(mocks.list).toHaveBeenCalledTimes(2);
    });
});

describe("checkpoints of a trashed chat", () => {
    it("closes the open dialog with a notice when its chat is trashed", async () => {
        const { assembleChats, installChatTrashState } = await import("src/ts/storage/chatStore.svelte");
        const revision = "00000000-0000-4000-8000-000000000000:1:1";
        const rows = ["k", "other"].map((id) => ({
            characterId: "c",
            id,
            revision,
            trashedAt: null,
            data: { id, name: id, note: "", localLore: [], message: [] },
        }));
        assembleChats([{ chaId: "c" }], rows, [{ characterId: "c", revision, ids: ["k", "other"] }]);
        await render();
        expect(close).not.toHaveBeenCalled();
        installChatTrashState(ref, revision, 100);
        await settle();
        expect(close).toHaveBeenCalledOnce();
        expect(mocks.normal).toHaveBeenCalledExactlyOnceWith(language.chatTrash.checkpointsClosed);
    });
});

describe("checkpoint load confirmation recheck", () => {
    it.each([true, false])("lists missing lore entries and retries only with consent (%s)", async (consent) => {
        const confirmation = { chatBaseRevision: "revision", pruneToken: "missing-entries" };
        mocks.load.mockResolvedValueOnce({ status: "orphaned", names: ["Old gate"], confirmation });
        mocks.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(consent);
        await render();
        select(rows[1]);
        button(labels.load).click();
        await settle();
        expect(mocks.confirm).toHaveBeenLastCalledWith(expect.stringContaining("Old gate"));
        expect(mocks.load).toHaveBeenCalledTimes(consent ? 2 : 1);
        if (consent) {
            expect(mocks.load).toHaveBeenLastCalledWith(ref, rows[1].id, confirmation);
            expect(mocks.normal).toHaveBeenCalledWith(labels.loaded);
        } else {
            expect(mocks.normal).not.toHaveBeenCalled();
        }
        expect(mocks.error).not.toHaveBeenCalled();
    });

    it("asks a second confirmation when the held chat revision changes while loadConfirm is open", async () => {
        const { acceptRemoteChat, assembleChats, seedChats } = await import("src/ts/storage/chatStore.svelte");
        const rev1 = "00000000-0000-4000-8000-000000000000:1:1";
        const rev2 = "00000000-0000-4000-8000-000000000000:1:2";
        const rev3 = "00000000-0000-4000-8000-000000000000:1:3";
        const chatData = { id: "k", name: "k", note: "", localLore: [], message: [] };
        assembleChats(
            [{ chaId: "c" }],
            [{ characterId: "c", id: "k", revision: rev1, trashedAt: null, data: chatData }],
            [{ characterId: "c", revision: rev1, ids: ["k"] }],
        );
        seedChats([{ characterId: "c", id: "k", revision: rev1 }], [{ characterId: "c", revision: rev1, ids: ["k"] }]);

        const firstConfirm = deferred<boolean>();
        const secondConfirm = deferred<boolean>();
        mocks.confirm.mockReturnValueOnce(firstConfirm.promise).mockReturnValueOnce(secondConfirm.promise);
        await render();
        select(rows[1]);
        button(labels.load).click();
        await settle();
        expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(labels.loadConfirm(rows[1].name));

        // Another edit advances the held revision while the dialog is open.
        acceptRemoteChat({ characterId: "c", id: "k", revision: rev2, trashedAt: null, data: chatData });
        firstConfirm.resolve(true);
        await settle();
        expect(mocks.confirm).toHaveBeenCalledTimes(2);
        expect(mocks.confirm).toHaveBeenLastCalledWith(labels.loadChangedConfirm(rows[1].name));
        expect(mocks.load).not.toHaveBeenCalled();

        // Declining the second confirmation aborts load; confirming proceeds.
        secondConfirm.resolve(false);
        await settle();
        expect(mocks.load).not.toHaveBeenCalled();

        const nextFirst = deferred<boolean>();
        const nextSecond = deferred<boolean>();
        mocks.confirm.mockReturnValueOnce(nextFirst.promise).mockReturnValueOnce(nextSecond.promise);
        mocks.load.mockResolvedValueOnce({ status: "loaded", chatRevision: rev3, safety: null });
        button(labels.load).click();
        await settle();
        acceptRemoteChat({ characterId: "c", id: "k", revision: rev3, trashedAt: null, data: chatData });
        nextFirst.resolve(true);
        await settle();
        nextSecond.resolve(true);
        await settle();
        expect(mocks.load).toHaveBeenCalledExactlyOnceWith(ref, rows[1].id);
    });

    it("asks a second confirmation when the chat's first revision arrives while loadConfirm is open", async () => {
        const { acceptRemoteChat, heldChatRevision } = await import("src/ts/storage/chatStore.svelte");
        const firstConfirm = deferred<boolean>();
        mocks.confirm.mockReturnValueOnce(firstConfirm.promise).mockResolvedValueOnce(false);
        await render();
        select(rows[1]);
        expect(heldChatRevision(ref)).toBeNull();
        button(labels.load).click();
        await settle();

        acceptRemoteChat({
            characterId: "c",
            id: "k",
            revision: "00000000-0000-4000-8000-000000000000:1:1",
            trashedAt: null,
            data: { id: "k", name: "Story", note: "", localLore: [], message: [] },
        });
        firstConfirm.resolve(true);
        await settle();
        expect(mocks.confirm).toHaveBeenCalledTimes(2);
        expect(mocks.confirm).toHaveBeenLastCalledWith(labels.loadChangedConfirm(rows[1].name));
        expect(mocks.load).not.toHaveBeenCalled();
    });
});
