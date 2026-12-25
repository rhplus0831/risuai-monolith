import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());

import { language } from "src/lang";
import { languageEnglish } from "src/lang/en";
import { languageKorean } from "src/lang/ko";
import { alertConfirm, alertSelect } from "src/ts/alert";
import UnsavedEditorDrafts from "src/lib/Others/UnsavedEditorDrafts.svelte";
import { mountDraftBox, type Rows } from "src/ts/tests/draftBox";
import {
    chooseDraftLeave,
    createEditorDraft,
    createEditorDraftScope,
    discardEditorDraft,
    draftSnapshot,
    editorDrafts,
    preserveEditorDraft,
    restoreEditorDraft,
    sameDraft,
    savedEditorDraft,
    submitEditorDraft,
    updateEditorDraft,
    type DraftIdentity,
    type LeaveChoice,
} from "./editorDrafts.svelte";
import { keepClear } from "./keepClear.svelte";

const identity = (): DraftIdentity => ({ owner: "page", lifetime: { row: Symbol("row") }, field: "section" });
const mounted: ReturnType<typeof mount>[] = [];
afterEach(async () => {
    for (const instance of mounted.splice(0)) await unmount(instance);
    for (const record of editorDrafts.records) discardEditorDraft(record.id);
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.mocked(alertConfirm).mockReset();
    vi.mocked(alertSelect).mockReset();
});

describe("detached editor drafts", () => {
    it("detaches mutable collections while retaining symbol row identity and structural equality", () => {
        const key = Symbol("metadata");
        const input = {
            identity: identity(),
            [key]: { text: "typed" },
            list: [{ text: "section" }],
            date: new Date(123),
            people: new Set([{ id: "person" }]),
            fields: new Map([[{ id: "field" }, { value: "base" }]]),
        };
        const copy = draftSnapshot(input);
        expect(copy).not.toBe(input);
        expect(copy.identity.lifetime).not.toBe(input.identity.lifetime);
        expect(sameDraft(copy, input)).toBe(true);
        expect(sameDraft(copy.identity, identity())).toBe(false);
        input.list[0].text = "remote";
        input[key].text = "changed";
        input.date.setTime(456);
        input.people.clear();
        input.fields.clear();
        expect(copy.list).toEqual([{ text: "section" }]);
        expect(copy[key]).toEqual({ text: "typed" });
        expect(copy.date.getTime()).toBe(123);
        expect([...copy.people]).toEqual([{ id: "person" }]);
        expect([...copy.fields]).toEqual([[{ id: "field" }, { value: "base" }]]);
        expect(sameDraft(copy, input)).toBe(false);
    });

    it("rejects function values even when nested in a lifetime or collection", () => {
        for (const value of [{ lifetime: { read: () => "text" } }, new Map([["read", () => "text"]])]) {
            expect(() => draftSnapshot(value)).toThrow(TypeError);
        }
    });

    it("drops structurally clean drafts and preserves dirty data exactly once", () => {
        const clean = createEditorDraft({ label: "Clean", base: { text: "base" }, value: { text: "base" } });
        preserveEditorDraft(clean);
        expect(editorDrafts.records).toEqual([]);
        const id = createEditorDraft({ identity: identity(), label: "Section", base: "base", value: "typed" });
        preserveEditorDraft(id);
        preserveEditorDraft(id);
        expect(editorDrafts.records).toMatchObject([{ id, base: "base", value: "typed", state: "preserved" }]);
        expect(editorDrafts.records).toHaveLength(1);
    });

    it("acknowledges only the submitted version, retaining text typed while a save is pending", () => {
        const id = createEditorDraft({ label: "Section", base: "base", value: "submitted" });
        const pending = submitEditorDraft(id)!;
        updateEditorDraft(id, "typed during save");
        expect(savedEditorDraft(pending)).toBe(false);
        expect(editorDrafts.records).toMatchObject([{ id, value: "typed during save", base: "base" }]);
        // Returning to the same text is still a newer edit than the pending submission.
        updateEditorDraft(id, "submitted");
        expect(savedEditorDraft(pending)).toBe(false);
        expect(savedEditorDraft(submitEditorDraft(id))).toBe(true);
        expect(editorDrafts.records).toEqual([]);
    });

    it("restores only the same identity and base and never rebases a conflicted draft", () => {
        const address = identity();
        const id = createEditorDraft({
            identity: address,
            label: "Section",
            base: { text: "base" },
            value: { text: "typed" },
        });
        preserveEditorDraft(id);
        expect(restoreEditorDraft(identity(), { text: "base" })).toBeUndefined();
        const restored = restoreEditorDraft(address, { text: "base" })!;
        expect(restored).toEqual({ text: "typed" });
        restored.text = "mutated outside";
        expect(restoreEditorDraft(address, { text: "remote" })).toBeUndefined();
        expect(editorDrafts.records).toMatchObject([
            { id, base: { text: "base" }, value: { text: "typed" }, state: "conflicted" },
        ]);
        expect(restoreEditorDraft(address, { text: "base" })).toBeUndefined();
    });
});

it("has each text about unsaved drafts in Korean", () => {
    expect(Object.keys(languageKorean.unsavedEditorDrafts).sort()).toEqual(
        Object.keys(languageEnglish.unsavedEditorDrafts).sort(),
    );
});

describe("shared leave decision", () => {
    it.each<[string, LeaveChoice]>([
        ["0", "stay"],
        ["1", "keep"],
        ["2", "discard"],
        ["", "stay"],
    ])("maps answer %j to %s with explicit recovery choices", async (answer, choice) => {
        vi.mocked(alertSelect).mockResolvedValueOnce(answer);
        expect(await chooseDraftLeave()).toBe(choice);
        const text = language.unsavedEditorDrafts;
        expect(alertSelect).toHaveBeenCalledExactlyOnceWith(
            [text.stay, text.keepAndLeave, text.discard],
            text.leaveQuestion,
        );
    });

    it.each(["stay", "keep", "discard"] as const)(
        "%s applies once to the dirty scope, including disposal",
        async (choice) => {
            const scope = createEditorDraftScope();
            const address = identity();
            const slot = scope.register(() => ({ identity: address, label: "Section", base: "base", value: "typed" }));
            vi.mocked(alertSelect).mockResolvedValueOnce({ stay: "0", keep: "1", discard: "2" }[choice]);
            expect(slot.dirty()).toBe(true);
            expect(await scope.leave()).toBe(choice !== "stay");
            expect(editorDrafts.records).toHaveLength(choice === "discard" ? 0 : 1);
            if (choice !== "discard")
                expect(editorDrafts.records[0].state).toBe(choice === "keep" ? "preserved" : "editing");
            scope.dispose();
            expect(editorDrafts.records).toHaveLength(choice === "discard" ? 0 : 1);
        },
    );

    it("keeps a form that was only opened when it is left only if its Save was refused", () => {
        const scope = createEditorDraftScope();
        const form = { label: "New effect", base: null, value: { type: "v2SetVar" }, untouched: true };
        const left = scope.register(() => form);
        left.sync();
        left.dispose();
        expect(editorDrafts.records).toEqual([]);

        const refused = scope.register(() => form);
        refused.preserve(true);
        refused.dispose();
        expect(editorDrafts.records).toMatchObject([{ value: form.value, state: "conflicted" }]);
    });

    it("preserves the old base as conflicted when a mounted field is replaced remotely", () => {
        const scope = createEditorDraftScope();
        let input = { identity: identity(), label: "Section", base: "base", value: "typed" };
        const slot = scope.register(() => input);
        slot.sync();
        input = { ...input, base: "remote", value: "remote" };
        slot.sync();
        scope.dispose();
        expect(editorDrafts.records).toMatchObject([{ base: "base", value: "typed", state: "conflicted" }]);
        expect(editorDrafts.records).toHaveLength(1);
    });
});

it("renders only recoverable drafts with selectable readonly text, Copy, and a confirmed Discard", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    mounted.push(mount(UnsavedEditorDrafts, { target }));
    flushSync();
    expect(target.children).toHaveLength(0);
    const editing = createEditorDraft({ label: "Still editing", base: "", value: "active" });
    const preserved = createEditorDraft({ label: "Note", base: "base", value: "recover me" });
    const conflicted = createEditorDraft({ label: "Conflict", base: "old", value: "keep my text" });
    preserveEditorDraft(preserved);
    preserveEditorDraft(conflicted, true);
    flushSync();
    const sections = target.querySelectorAll("section");
    expect(sections).toHaveLength(2);
    expect(target.textContent).not.toContain("Still editing");
    expect(sections[1].textContent).toContain(language.unsavedEditorDrafts.conflict);
    const textarea = sections[0].querySelector("textarea")!;
    expect(textarea.value).toBe("recover me");
    expect(textarea.readOnly).toBe(true);
    expect(textarea.disabled).toBe(false);
    textarea.focus();
    textarea.select();
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionEnd - textarea.selectionStart).toBe(textarea.value.length);
    const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const buttons = sections[0].querySelectorAll("button");
    expect(buttons[0].textContent?.trim()).toBe(language.unsavedEditorDrafts.copy);
    buttons[0].click();
    await tick();
    expect(clipboard).toHaveBeenCalledExactlyOnceWith("recover me");
    expect(editorDrafts.records).toHaveLength(3);
    expect(buttons[1].textContent?.trim()).toBe(language.unsavedEditorDrafts.discard);
    for (const confirmed of [false, true]) {
        vi.mocked(alertConfirm).mockResolvedValue(confirmed);
        buttons[1].click();
        await tick();
        flushSync();
        expect(editorDrafts.records.map((record) => record.id)).toEqual(
            confirmed ? [editing, conflicted] : [editing, preserved, conflicted],
        );
        expect(alertConfirm).toHaveBeenLastCalledWith(expect.stringContaining("Note"));
    }
    expect(target.querySelectorAll("textarea")).toHaveLength(1);
});

it("keeps a draft that its editor took back while Discard was asking", async () => {
    const draft = { identity: identity(), label: "Note", base: "base", value: "recover me" };
    const id = createEditorDraft(draft);
    preserveEditorDraft(id);
    const target = document.createElement("div");
    document.body.append(target);
    mounted.push(mount(UnsavedEditorDrafts, { target }));
    flushSync();
    let answer!: (confirmed: boolean) => void;
    vi.mocked(alertConfirm).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    target.querySelectorAll("button")[1].click();
    expect(createEditorDraft(draft)).toBe(id);
    answer(true);
    await tick();
    expect(editorDrafts.records).toMatchObject([{ id, value: "recover me", state: "editing" }]);
});

describe("the box of unsaved drafts", () => {
    /** Something at the lower right that the box keeps off, until the returned function is called. */
    function show(id: string) {
        const element = document.body.appendChild(document.createElement("div"));
        element.id = id;
        return keepClear(element) as () => void;
    }

    it("takes the lowest gap that it fits into, and its corner with nothing there", async () => {
        const rows: Rows = {};
        const box = await mountDraftBox(rows);
        expect(box()).toBe(0);
        rows["#progress"] = [690, 740];
        const hideProgress = show("progress");
        expect(box()).toBe(0);
        rows["#message"] = [745, 800];
        const hideMessage = show("message");
        expect(box()).toBe(110);
        hideProgress();
        expect(box()).toBe(55);
        hideMessage();
        expect(box()).toBe(0);
    });

    it("follows a message box that grows, scrolls away, or stands in a window of another height", async () => {
        let resized!: () => void;
        const observed: Element[] = [];
        const disconnect = vi.fn<() => void>();
        vi.stubGlobal(
            "ResizeObserver",
            class {
                constructor(callback: () => void) {
                    resized = callback;
                }
                observe = (element: Element) => observed.push(element);
                disconnect = disconnect;
            },
        );
        const rows: Rows = { "#message": [740, 800] };
        show("message");
        const message = document.querySelector("#message")!;
        const box = await mountDraftBox(rows);
        expect(box()).toBe(60);
        expect(observed).toEqual([message]);
        rows["#message"] = [600, 800];
        resized();
        expect(box()).toBe(200);
        rows["#message"] = [780, 980];
        message.dispatchEvent(new Event("scroll"));
        expect(box()).toBe(20);
        rows["#message"] = [900, 1100];
        message.dispatchEvent(new Event("scroll"));
        expect(box()).toBe(0);
        rows["#message"] = [540, 600];
        vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(600);
        window.dispatchEvent(new Event("resize"));
        expect(box()).toBe(60);

        // With something else on the screen, one event still measures once.
        show("menu");
        box();
        expect(disconnect).toHaveBeenCalledOnce();
        const { mock } = vi.mocked(message.getBoundingClientRect);
        const before = mock.contexts.length;
        message.dispatchEvent(new Event("scroll"));
        expect(mock.contexts.slice(before).filter((element) => element === message)).toHaveLength(1);
    });

    it("stays in the part of the screen that an open keyboard leaves visible", async () => {
        const visible = Object.assign(new EventTarget(), { scale: 1, offsetTop: 0 });
        vi.stubGlobal("visualViewport", visible);
        show("message");
        const box = await mountDraftBox({ "#message": [740, 800] });
        const height = () => {
            expect(box()).toBe(60);
            return document.querySelector("details")!.style.maxHeight;
        };
        expect(height()).toBe("min(740px - 1.5rem, 70vh)");
        for (const type of ["scroll", "resize"]) {
            Object.assign(visible, { scale: 1, offsetTop: 336 });
            visible.dispatchEvent(new Event(type));
            expect(height()).toBe("min(404px - 1.5rem, 70vh)");
            // Zoomed in, the visible part moves as well.
            visible.scale = 2;
            visible.dispatchEvent(new Event(type));
            expect(height()).toBe("min(740px - 1.5rem, 70vh)");
        }
    });
});
