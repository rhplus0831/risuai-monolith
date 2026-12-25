import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { alertReloadNotice, dismissReloadNotice, refusedDrafts, reloadNotice, type RefusedChange } from "src/ts/alert";
import { createEditorDraft, discardEditorDraft, updateEditorDraft } from "src/ts/gui/editorDrafts.svelte";
import { noteServerBuild } from "src/ts/network/serverUpdateNotice";
import { recoveryDrafts } from "src/ts/storage/recoveryDrafts.svelte";
import { pageDraftJournal, type DraftEntry, type DraftJournal } from "src/ts/storage/draftJournal";
import ReloadNotice from "./ReloadNotice.svelte";

vi.mock(
    "src/ts/buildInfo",
    () =>
        ({
            buildInfo: { commit: "123456789", date: null, dirty: false },
            buildId: "123456789",
        }) satisfies typeof import("src/ts/buildInfo"),
);

const NOW = Date.UTC(2026, 9, 28, 12);
let target: HTMLDivElement;
let component: ReturnType<typeof mount> | undefined;
const draft: DraftEntry = {
    format: 1,
    type: "draft",
    id: "recovered",
    epoch: "previous-epoch",
    scope: "record",
    target: "ui\0main",
    createdAt: NOW - 60_000,
    size: 20,
    layers: { latest: { version: 1, value: { op: "update", baseRevision: "old-base", text: '{"theme":"local"}' } } },
};
const buttons = () => [...target.querySelectorAll("button")];
const click = (label: string, index = 0) => {
    const matching = buttons().filter((button) => button.textContent?.trim() === label);
    expect(matching[index]).toBeDefined();
    matching[index].click();
    flushSync();
};

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(NOW);
    dismissReloadNotice();
    recoveryDrafts.replace([], "current-epoch");
    target = document.createElement("div");
    document.body.append(target);
    component = mount(ReloadNotice, { target });
    flushSync();
});
afterEach(async () => {
    if (component) await unmount(component);
    target.remove();
    recoveryDrafts.replace([], "current-epoch");
    recoveryDrafts.noteWaiting();
    refusedDrafts.clear();
    dismissReloadNotice();
    noteServerBuild("123456789");
    vi.clearAllTimers();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

it("shows Reload and Dismiss controls for a server build update", () => {
    noteServerBuild("server-build");
    flushSync();

    const banner = target.querySelector("[data-server-update-notice]")!;
    expect(banner).not.toBeNull();
    expect(banner.getAttribute("data-server-update-notice")).toBe("server-build");
    expect(banner.textContent).toContain(language.serverUpdateNotice.replace("{build}", "server-build"));
    const reload = banner.querySelector<HTMLButtonElement>("[data-server-update-reload] button")!;
    const [, dismiss] = [...banner.querySelectorAll("button")];
    expect(reload).not.toBeNull();
    expect(reload.textContent?.trim()).toBe(language.serverUpdateReload);
    expect(dismiss.textContent?.trim()).toBe(language.resourceNoticeDismiss);

    const reloadPage = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    reload.click();
    expect(reloadPage).toHaveBeenCalledOnce();
    dismiss.click();
    flushSync();
    expect(target.querySelector("[data-server-update-notice]")).toBeNull();
});

it("stores the text of an open editor before Reload leaves the page", async () => {
    let stored!: (outcome: "written") => void;
    const put = vi
        .spyOn(pageDraftJournal(), "putEditorText")
        .mockReturnValue(new Promise((resolve) => (stored = resolve)));
    const reloadPage = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    const editor = createEditorDraft({ label: "Message · K", base: "saved", value: "saved" });
    updateEditorDraft(editor, "half an edit");
    noteServerBuild("server-build");
    flushSync();
    click(language.serverUpdateReload);
    expect(put).toHaveBeenCalledWith(expect.any(String), "Message · K", "half an edit");
    expect(reloadPage).not.toHaveBeenCalled();
    stored("written");
    await vi.waitFor(() => expect(reloadPage).toHaveBeenCalledOnce());
    discardEditorDraft(editor);
});

it("reactively links to the recovery dialog without a conflict and keeps drafts through review and independent dismissals", () => {
    expect(target.querySelector('[role="status"]')).toBeNull();
    recoveryDrafts.replace([draft], "current-epoch");
    flushSync();
    expect(target.textContent).toContain(language.resourceRecoveryDrafts);
    expect(buttons().map((button) => button.textContent?.trim())).toEqual([
        language.recoveryDrafts.review,
        language.resourceNoticeDismiss,
    ]);
    click(language.recoveryDrafts.review);
    expect(recoveryDrafts.isOpen).toBe(true);
    expect(target.querySelector('[role="dialog"]')).not.toBeNull();
    expect(target.textContent).toContain(language.recoveredChanges);
    // The notice's drafts part would cover the dialog's header; it waits until the dialog closes.
    expect(buttons().some((button) => button.textContent?.trim() === language.recoveryDrafts.review)).toBe(false);
    recoveryDrafts.close();
    flushSync();
    expect(target.querySelector('[role="dialog"]')).toBeNull();
    expect(recoveryDrafts.entries).toEqual([{ ...draft, otherEpoch: true }]);
    expect(target.textContent).toContain(language.resourceRecoveryDrafts);

    alertReloadNotice("A remote conflict");
    flushSync();
    click(language.resourceNoticeDismiss, 0);
    expect(get(reloadNotice)).toBeNull();
    expect(target.textContent).toContain(language.resourceRecoveryDrafts);
    alertReloadNotice("Another remote conflict");
    flushSync();
    click(language.resourceNoticeDismiss, 1);
    expect(target.textContent).not.toContain(language.resourceRecoveryDrafts);
    expect(target.textContent).toContain("Another remote conflict");
    expect(get(reloadNotice)).toBe("Another remote conflict");
    expect(recoveryDrafts.entries).toHaveLength(1);
    click(language.resourceNoticeDismiss);
    expect(target.querySelector('[role="status"]')).toBeNull();

    // The dialog still opens after the notice was dismissed (the Settings row opens it).
    void recoveryDrafts.open();
    flushSync();
    expect(target.querySelector('[role="dialog"]')).not.toBeNull();
    recoveryDrafts.close();
    flushSync();
});

it("reminds again of a draft that is filed after the reminder was dismissed, not of those it covered", () => {
    const [first, second, third] = ["first", "second", "third"].map((id) => ({ ...draft, id }));
    const list = (...entries: (typeof draft)[]) => {
        recoveryDrafts.replace(entries, "current-epoch");
        flushSync();
        return target.textContent!.includes(language.resourceRecoveryDrafts);
    };
    expect(list(first, second)).toBe(true);
    click(language.resourceNoticeDismiss);
    expect(list(first, second)).toBe(false);
    expect(list(second)).toBe(false);
    expect(list(second, third)).toBe(true);
    click(language.resourceNoticeDismiss);
    expect(list(second, third)).toBe(false);
    expect(list()).toBe(false);
});

const count = (text: string) => target.textContent!.split(text).length - 1;
const refuse = (id: string, change: RefusedChange | null) => {
    refusedDrafts.set(id, change);
    flushSync();
};
const list = (...ids: string[]) => {
    recoveryDrafts.replace(
        ids.map((id) => ({ ...draft, id })),
        "current-epoch",
    );
    flushSync();
};

it("tells a refused change in one notice with Review until its draft is gone, apart from an earlier draft's reminder", () => {
    const refused = language.chatChangesRefused.notice("Harbor", "- Message text");
    list("earlier");
    // The notice does not wait for the draft to be stored and listed.
    refuse("new", { chat: "Harbor", changes: ["Message text"] });
    for (const listed of [false, true]) {
        if (listed) list("earlier", "new");
        expect([count(refused), count(language.resourceRecoveryDrafts)]).toEqual([1, 1]);
        expect(target.querySelector("[data-reload-notice]")).not.toBeNull();
        expect(buttons().map((button) => button.textContent?.trim())).toEqual([
            language.recoveryDrafts.review,
            language.resourceNoticeDismiss,
            language.recoveryDrafts.review,
            language.resourceNoticeDismiss,
        ]);
    }
    click(language.recoveryDrafts.review);
    expect(recoveryDrafts.isOpen).toBe(true);
    expect(count(refused)).toBe(0);
    expect(buttons().some((button) => button.textContent?.trim() === language.recoveryDrafts.review)).toBe(false);
    recoveryDrafts.close();
    flushSync();
    expect(count(refused)).toBe(1);
    // Applied or discarded.
    list("earlier");
    expect([count(refused), count(language.resourceRecoveryDrafts)]).toEqual([0, 1]);
    expect(target.querySelector("[data-reload-notice]")).toBeNull();
});

it("dismisses the notice of a refused change and the reminder of an earlier draft each for itself", () => {
    const refused = (chat: string) => language.chatChangesRefused.notice(chat, "- Message text");
    list("earlier", "new");
    refuse("new", { chat: "Harbor", changes: ["Message text"] });
    click(language.resourceNoticeDismiss, 0);
    expect([count(refused("Harbor")), count(language.resourceRecoveryDrafts)]).toEqual([0, 1]);
    click(language.resourceNoticeDismiss);
    expect(target.querySelector('[role="status"]')).toBeNull();
    refuse("newer", { chat: "Lighthouse", changes: ["Message text"] });
    list("earlier", "new", "newer");
    expect([count(refused("Lighthouse")), count(language.resourceRecoveryDrafts)]).toEqual([1, 0]);
    expect(recoveryDrafts.entries).toHaveLength(3);
});

it("tells several refused changes in one notice, each until its own draft is gone", () => {
    const { notice } = language.chatChangesRefused;
    const other = `${language.resourceReloaded} ${language.resourceRecoveryDrafts}`;
    list("a", "b", "c", "d");
    refuse("a", { chat: "Harbor", changes: ["Message text", "Author's Note"] });
    refuse("b", { chat: "Harbor", changes: ["Message text"] });
    refuse("c", { chat: "Lighthouse", changes: ["Message text"] });
    refuse("d", null);
    const text = () => target.querySelector('[role="status"] span')!.textContent;
    expect(text()).toBe(
        `${notice("Harbor”, “Lighthouse", "- Harbor: Message text\n- Harbor: Author's Note\n- Lighthouse: Message text")}\n\n${other}`,
    );
    expect(buttons().map((button) => button.textContent?.trim())).toEqual([
        language.recoveryDrafts.review,
        language.resourceNoticeDismiss,
    ]);
    list("b", "d");
    expect(text()).toBe(`${notice("Harbor", "- Message text")}\n\n${other}`);
    list("d");
    expect(text()).toBe(other);
    list();
    expect(target.querySelector('[role="status"]')).toBeNull();
});

it("says that unsaved edits still wait until they are recovered, apart from the draft reminder", () => {
    const wait = (keys: string[]) => {
        recoveryDrafts.noteWaiting({ enabled: true, reserved: new Set(keys) } as unknown as DraftJournal);
        flushSync();
    };
    wait(["chat"]);
    expect(target.querySelector('[role="status"]')!.textContent).toContain(language.recoveryDrafts.waiting);
    recoveryDrafts.replace([draft], "current-epoch");
    wait([]);
    expect(target.textContent).not.toContain(language.recoveryDrafts.waiting);
    expect(target.textContent).toContain(language.resourceRecoveryDrafts);
    wait(["chat"]);
    click(language.resourceNoticeDismiss, 1);
    expect(target.textContent).not.toContain(language.recoveryDrafts.waiting);
    expect(target.textContent).toContain(language.resourceRecoveryDrafts);
});
