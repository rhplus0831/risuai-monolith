import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { alertReloadNotice, dismissReloadNotice, reloadNotice } from "src/ts/alert";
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
