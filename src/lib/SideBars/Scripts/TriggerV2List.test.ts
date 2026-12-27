// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { get, type Writable } from "svelte/store";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
import { reactiveProps } from "src/lib/UI/tests/reactiveProps.svelte";

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        terminalNotice: (await import("svelte/store")).writable<string | null>(null),
    }),
);

import { language } from "src/lang";
import { alertConfirm, alertError, terminalNotice } from "src/ts/alert";
import { NEXT_DIALOG_GAP_MS } from "src/ts/alertQueue";
import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import { initHotkey } from "src/ts/hotkey";
import { guardEditorDrafts } from "src/ts/storage/editorDraftGuard.svelte";
import type { triggerscript } from "../../../../shared/triggers.ts";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { alertStore, openPersonaList, settingsOpen } from "src/ts/stores.svelte";
import TriggerV2List from "./TriggerV2List.svelte";

let instance: ReturnType<typeof mount> | null = null;
let target: HTMLDivElement;
afterEach(async () => {
    if (instance) await unmount(instance);
    instance = null;
    target.remove();
    for (const draft of [...editorDrafts.records]) discardEditorDraft(draft.id);
    vi.mocked(alertConfirm).mockReset();
    vi.restoreAllMocks();
    vi.useRealTimers();
});
const button = (text: string) =>
    [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);
function click(node: HTMLButtonElement) {
    node.click();
    flushSync();
}

type EditorProps = { value: triggerscript[]; popupEditorContext?: unknown; lowLevelAble?: boolean };
const header: triggerscript = {
    comment: "",
    type: "manual",
    conditions: [],
    effect: [{ type: "v2Header", code: "", indent: 0 }],
};
function mountEditor(props: EditorProps) {
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(TriggerV2List, { target, props });
    flushSync();
    click(button(language.edit)!);
}
function openTriggerEditor(...triggers: triggerscript[]) {
    vi.useFakeTimers();
    installFlatDatabase({ characters: [] });
    const props = reactiveProps<EditorProps>({ value: [header, ...triggers] });
    mountEditor(props);
    return props;
}
/**
 * Opens the editor as the settings do, over a stored record: unlike a row of a plain list, a row removed from it can
 * no longer be read. Answers a reader of the first trigger's effects.
 */
function openStoredTriggerEditor(owner: "character" | "module", trigger: triggerscript) {
    vi.useFakeTimers();
    const triggers = () => structuredClone([header, trigger]);
    installFlatDatabase({
        characters: [{ chaId: "c", type: "character", name: "C", triggerscript: triggers() }],
        modules: [{ id: "m", name: "M", description: "", trigger: triggers() }],
    } as unknown as Parameters<typeof installFlatDatabase>[0]);
    const record = (owner === "character" ? characterList()[0] : settings.modules[0]) as unknown as {
        [field: string]: triggerscript[];
    };
    const field = owner === "character" ? "triggerscript" : "trigger";
    mountEditor({
        get value() {
            return record[field];
        },
        set value(next) {
            record[field] = next;
        },
    });
    return () => JSON.parse(JSON.stringify(record[field][1].effect)) as triggerscript["effect"];
}

const effectRows = () => [...document.querySelectorAll<HTMLButtonElement>("button.text-purple-500")];
const note = (value: string, indent = 0) => ({ type: "v2Comment", value, indent }) as const;
const noteTrigger = (comment: string, ...effect: triggerscript["effect"]): triggerscript => ({
    comment,
    type: "manual",
    conditions: [],
    effect,
});
function press(on: EventTarget, key: string, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    on.dispatchEvent(event);
    flushSync();
    return event;
}
const inputWith = (value: string) =>
    [...document.querySelectorAll<HTMLInputElement>("input")].find((node) => node.value === value)!;

/** Runs `act`, then lets it finish after an answer that is already given. */
async function settled(act: () => unknown) {
    await act();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
}
/** Runs `act` and answers whatever it asks with yes. */
async function confirmed(act: () => unknown) {
    vi.mocked(alertConfirm).mockResolvedValue(true);
    await settled(act);
    vi.mocked(alertConfirm).mockResolvedValue(false);
}

function openMenu(row: HTMLElement) {
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    flushSync();
}

function openForm(row: HTMLElement) {
    openMenu(row);
    const edit = [...document.querySelectorAll("button")]
        .filter((node) => node.textContent?.trim() === language.edit)
        .at(-1)!;
    click(edit);
}
const editFirstEffect = () => openForm(effectRows()[0]);

async function uploadTriggers(rows: unknown[]) {
    let picker: HTMLInputElement;
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementationOnce(function (this: HTMLInputElement) {
        picker = this;
    });
    click(document.querySelector<HTMLButtonElement>("button:has(.lucide-upload)")!);
    Object.defineProperty(picker!, "files", { value: [new File([JSON.stringify(rows)], "triggers.json")] });
    picker!.dispatchEvent(new Event("change"));
    await tick();
    flushSync();
}

it.each([
    ["null", null],
    ["missing type", { indent: 0 }],
    ["numeric type", { type: 5, indent: 0 }],
    ["non-numeric indentation", { type: "v2EndIndent", indent: "invalid" }],
] as const)("refuses the whole trigger upload for an effect with %s", async (_, invalid) => {
    const existing = { comment: "Existing", type: "manual", conditions: [], effect: [] } satisfies triggerscript;
    const props = openTriggerEditor(existing);
    vi.mocked(alertError).mockClear();
    await settled(() =>
        uploadTriggers([
            { ...existing, comment: "Valid" },
            { ...existing, comment: "Invalid", effect: [invalid] },
        ]),
    );
    expect(props.value.slice(1)).toEqual([existing]);
    expect(alertError).toHaveBeenCalledWith(language.errors.noData);
});

it("loads well-formed effects, keeps unknown names, and preserves the closing row's indentation", async () => {
    const props = openTriggerEditor({ comment: "Existing", type: "manual", conditions: [], effect: [] });
    const uploaded = {
        comment: "Imported",
        type: "manual",
        conditions: [],
        effect: [
            { type: "v2Loop", indent: 0 },
            { type: "futureEffect", indent: 1 },
            { type: "v2EndIndent", indent: 1, endOfLoop: true },
        ],
    };
    await settled(() => uploadTriggers([uploaded]));
    expect(props.value[2]).toEqual(uploaded);
    click(button("Imported")!);
    const rows = document.querySelectorAll<HTMLButtonElement>("button.text-purple-500");
    expect(rows[1].textContent).toContain("futureEffect");
    expect(rows[2].querySelector("div")!.style.marginLeft).toBe("1rem");
});

describe("a trigger file for a list with Low Level Access", () => {
    const lua = { comment: "Lua", type: "start", conditions: [], effect: [{ type: "triggerlua", code: "" }] };
    const existing = noteTrigger("Existing");
    function openWithAccess() {
        const props = openTriggerEditor(existing);
        props.lowLevelAble = true;
        flushSync();
        return props;
    }

    it("gives its triggers that access only after a yes", async () => {
        const props = openWithAccess();
        await settled(() => uploadTriggers([lua, lua]));
        expect.soft(props.value.slice(1)).toEqual([existing]);
        expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(language.triggerImportLowLevelWarning);

        await confirmed(() => uploadTriggers([lua, lua]));
        expect(props.value.slice(1)).toEqual([existing, lua, lua]);
    });

    it("needs no question when it is empty or the list has no such access", async () => {
        const props = openWithAccess();
        await settled(() => uploadTriggers([]));
        props.lowLevelAble = false;
        flushSync();
        await settled(() => uploadTriggers([lua]));
        expect(alertConfirm).not.toHaveBeenCalled();
        expect(props.value.slice(1)).toEqual([existing, lua]);
    });

    it.each<[string, (props: EditorProps) => unknown]>([
        ["another device replaced the list", (props) => (props.value = received(existing))],
        ["another character is shown", (props) => (props.popupEditorContext = "other")],
        ["the editor is gone", () => unmount(instance!).then(() => (instance = null))],
    ])("is left out when %s before the answer", async (_, change) => {
        const props = openWithAccess();
        vi.mocked(alertConfirm).mockImplementationOnce(async () => {
            await change(props);
            return true;
        });
        await settled(() => uploadTriggers([lua]));
        expect(alertConfirm).toHaveBeenCalledOnce();
        expect(props.value.slice(1)).toEqual([existing]);
    });
});

it("uses zero spacing for a stored closing row with a malformed indent without rewriting it", () => {
    const effect = { type: "v2EndIndent", indent: "invalid" };
    const props = openTriggerEditor({
        comment: "Old",
        type: "manual",
        conditions: [],
        effect: [effect] as unknown as triggerscript["effect"],
    });
    const row = document.querySelector<HTMLElement>("button.text-purple-500 div")!;
    expect(row.style.marginLeft).toBe("0rem");
    expect(props.value[1].effect).toEqual([effect]);
});

it.each([null, { indent: 1 }, { type: 5, indent: 1 }])(
    "keeps a malformed stored row %j removable inside a block",
    async (invalid) => {
        const effects = [
            { type: "v2Loop", indent: 0 },
            invalid,
            { type: "v2Comment", value: "Note", indent: 1 },
            { type: "v2EndIndent", indent: 1, endOfLoop: true },
        ];
        const props = openTriggerEditor({
            comment: "Old",
            type: "manual",
            conditions: [],
            effect: effects as triggerscript["effect"],
        });
        const row = document.querySelectorAll<HTMLButtonElement>("button.text-purple-500")[1];
        expect(row.textContent).toContain(language.triggerDesc.v2UnsupportedTriggerDesc);
        expect(props.value[1].effect).toEqual(effects);
        row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        flushSync();
        expect(button(language.copy)).toBeUndefined();
        await confirmed(() => click(button(language.remove)!));
        expect(props.value[1].effect).toEqual([effects[0], effects[2], effects[3]]);
    },
);

it("measures nested guides once per selection, effect insertion and resize", async () => {
    const props = openTriggerEditor(
        { comment: "Empty", type: "manual", conditions: [], effect: [] },
        {
            comment: "Nested",
            type: "manual",
            conditions: [],
            effect: [
                { type: "v2Loop", indent: 0 },
                { type: "v2Loop", indent: 1 },
                { type: "v2EndIndent", indent: 2, endOfLoop: true },
                { type: "v2EndIndent", indent: 1, endOfLoop: true },
            ],
        },
    );
    await vi.runAllTimersAsync();
    const pane = button("...")!.parentElement!;
    const bounds = vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 10, 200, 200));
    vi.spyOn(HTMLButtonElement.prototype, "getBoundingClientRect").mockImplementation(function (
        this: HTMLButtonElement,
    ) {
        const index = [...pane.querySelectorAll("button.text-purple-500")].indexOf(this);
        return new DOMRect(0, 10 + index * 20, 200, 20);
    });
    async function checkGuides(heights: string[]) {
        flushSync();
        await vi.runAllTimersAsync();
        flushSync();
        const guides = pane.querySelectorAll<HTMLDivElement>("div.absolute.w-px");
        expect([...guides].map((guide) => guide.style.height)).toEqual(heights);
        expect.soft(bounds).toHaveBeenCalledTimes(1);
        bounds.mockClear();
    }
    click(button("Nested")!);
    await checkGuides(["50px", "10px"]);
    props.value[2].effect.splice(2, 0, { type: "v2Comment", value: "Note", indent: 2 });
    await checkGuides(["70px", "30px"]);
    window.dispatchEvent(new Event("resize"));
    await checkGuides(["70px", "30px"]);
});

it("restores the trigger and effect list positions on returning from the palette and resets effects for another trigger", () => {
    openTriggerEditor(
        { comment: "First", type: "manual", conditions: [], effect: [] },
        { comment: "Second", type: "manual", conditions: [], effect: [] },
    );
    const triggers = () => button("First")!.parentElement!;
    const effects = () => button("...")!.parentElement!;
    triggers().scrollTop = 43;
    triggers().dispatchEvent(new Event("scroll"));
    effects().scrollTop = 81;
    effects().dispatchEvent(new Event("scroll"));
    // The latest scroll event can still be queued when the palette opens.
    effects().scrollTop = 85;
    const add = button("...")!;
    click(add);
    click(add);
    click(document.querySelector<HTMLButtonElement>("button:has(.lucide-arrow-left)")!);
    vi.runAllTimers();
    flushSync();
    expect(triggers().scrollTop).toBe(43);
    expect(effects().scrollTop).toBe(85);
    click(button("Second")!);
    expect(triggers().scrollTop).toBe(43);
    expect(effects().scrollTop).toBe(0);
});

it.each(["0", "{{getvar::target}}"])(
    "requires an explicit index before saving a lorebook deletion with %s",
    (index) => {
        const props = openTriggerEditor({ comment: "Caller", type: "manual", conditions: [], effect: [] });
        const add = button("...")!;
        click(add);
        click(add);
        click(button(language.triggerCategories["Lorebook V2"])!);
        click(button(language.triggerDesc.v2DeleteLorebookByIndex)!);
        const save = button("Save")!;
        expect(save.disabled).toBe(true);
        const field = document.querySelector<HTMLInputElement>('input[type="text"]')!;
        field.value = "  ";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
        expect(save.disabled).toBe(true);
        click(save);
        expect(props.value[1].effect).toEqual([]);
        field.value = index;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
        expect(save.disabled).toBe(false);
        click(save);
        expect(props.value[1].effect).toEqual([
            { type: "v2DeleteLorebookByIndex", indexType: "value", index, indent: 0 },
        ]);
    },
);

it("requires a named Run Trigger target and saves the selected name verbatim", () => {
    const props = openTriggerEditor(
        { comment: "Caller", type: "manual", conditions: [], effect: [] },
        { comment: "", type: "manual", conditions: [], effect: [] },
        { comment: "  ", type: "manual", conditions: [], effect: [] },
        { comment: " Child ", type: "input", conditions: [], effect: [] },
    );
    const add = button("...")!;
    click(add);
    click(add);
    click(button(language.triggerDesc.v2RunTrigger)!);
    const select = document.querySelector<HTMLSelectElement>("select")!;
    const save = button("Save")!;
    expect(save.disabled).toBe(true);
    click(save);
    expect(props.value[1].effect).toEqual([]);
    expect([...select.options].filter((option) => !option.disabled).map((option) => option.value)).toEqual([
        "Caller",
        " Child ",
    ]);
    changeSelect(select, " Child ");
    flushSync();
    expect(save.disabled).toBe(false);
    click(save);
    expect(props.value[1].effect).toEqual([{ type: "v2RunTrigger", target: " Child ", indent: 0 }]);
});

it("keeps a blank Run Trigger target inert when an unnamed trigger receives a name", () => {
    const props = openTriggerEditor(
        { comment: "", type: "manual", conditions: [], effect: [] },
        {
            comment: "Caller",
            type: "manual",
            conditions: [],
            effect: [{ type: "v2RunTrigger", target: "", indent: 0 }],
        },
    );
    const name = document.querySelector<HTMLInputElement>("input")!;
    name.value = "Reset";
    name.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(props.value[1].comment).toBe("Reset");
    expect(props.value[2].effect[0]).toMatchObject({ target: "" });
});

it("creates an Else block through the If form", () => {
    const props = openTriggerEditor({ comment: "Branch", type: "manual", conditions: [], effect: [] });
    const add = button("...")!;
    click(add);
    click(add);
    expect(button(language.triggerDesc.v2Else)).toBeUndefined();
    click(button(language.triggerDesc.v2IfAdvanced)!);
    document.querySelector<HTMLInputElement>(`input[alt="${language.triggerInputLabels.addElse}"]`)!.click();
    flushSync();
    click(button("Save")!);
    expect(props.value[1].effect).toMatchObject([
        { type: "v2IfAdvanced", indent: 0 },
        { type: "v2EndIndent", indent: 1 },
        { type: "v2Else", indent: 0 },
        { type: "v2EndIndent", indent: 1 },
    ]);
});

it.each(["paste", "palette"])(
    "inserts at the start of a nested Else body by %s, keeping the If and Else paired",
    (action) => {
        const original: triggerscript["effect"] = [
            { type: "v2Loop", indent: 0 },
            { type: "v2If", condition: "=", targetType: "value", target: "1", source: "x", indent: 1 },
            { type: "v2EndIndent", indent: 2 },
            { type: "v2Else", indent: 1 },
            { type: "v2Comment", value: "Else body", indent: 2 },
            { type: "v2EndIndent", indent: 2 },
            { type: "v2EndIndent", indent: 1, endOfLoop: true },
            { type: "v2Comment", value: "After", indent: 0 },
        ];
        const props = openTriggerEditor({ comment: "Branch", type: "input", conditions: [], effect: original });
        const rows = document.querySelectorAll<HTMLButtonElement>("button.text-purple-500");
        if (action === "paste") {
            const menu = (row: HTMLButtonElement, label: string) => {
                row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
                flushSync();
                click(button(label)!);
            };
            menu(rows[7], language.copy);
            menu(rows[3], language.paste);
        } else {
            click(rows[3]);
            click(rows[3]);
            click(button(language.triggerDesc.v2Comment)!);
            click(button("Save")!);
        }
        expect(props.value[1].effect).toEqual([
            ...original.slice(0, 4),
            { type: "v2Comment", value: action === "paste" ? "After" : "", indent: 2 },
            ...original.slice(4),
        ]);
    },
);

it.each([
    ["input", false],
    ["input", true],
    ["display", true],
    ["request", true],
] as const)(
    "%s with low-level access %s gates the persona setter in the palette and opens its stored edit form",
    (type, lowLevelAble) => {
        vi.useFakeTimers();
        installFlatDatabase({ characters: [] });
        const value: triggerscript[] = [
            { comment: "", type: "manual", conditions: [], effect: [{ type: "v2Header", code: "", indent: 0 }] },
            {
                comment: "Stored persona effect",
                type,
                conditions: [],
                effect: [{ type: "v2SetPersonaDesc", valueType: "value", value: "Saved description", indent: 0 }],
            },
        ];
        const props = reactiveProps({ value, lowLevelAble });
        target = document.createElement("div");
        document.body.append(target);
        instance = mount(TriggerV2List, { target, props });
        flushSync();
        click(button(language.edit)!);
        expect(button("Stored persona effect")).toBeDefined();
        const effect = document.querySelector<HTMLButtonElement>("button.text-purple-500")!;
        expect(effect).not.toBeNull();
        effect.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        flushSync();
        const edit = [...document.querySelectorAll("button")]
            .filter((node) => node.textContent?.trim() === language.edit)
            .at(-1)!;
        click(edit);
        expect(document.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Saved description");
        expect(props.value[1].effect).toEqual(value[1].effect);
        click(document.querySelector<HTMLButtonElement>("button:has(.lucide-arrow-left)")!);
        const add = button("...")!;
        click(add);
        click(add);
        const data = button(language.triggerCategories.Data);
        if (type === "input") {
            expect(data).toBeDefined();
            click(data!);
            expect(button(language.triggerDesc.v2GetPersonaDesc)).toBeDefined();
        }
        expect(button(language.triggerDesc.v2SetPersonaDesc)).toBeUndefined();
        const lowLevel = button(language.triggerCategories["Low Level"]);
        const allowed = type === "input" && lowLevelAble;
        expect(!!lowLevel).toBe(allowed);
        if (lowLevel) {
            click(lowLevel);
            expect(button(language.triggerDesc.v2SetPersonaDesc)).toBeDefined();
            expect(button(language.triggerDesc.v2RunLLM)).toBeDefined();
        }
        expect(props.value[1].effect).toEqual([
            { type: "v2SetPersonaDesc", valueType: "value", value: "Saved description", indent: 0 },
        ]);
    },
);

it("keeps a changed Else body and preserves a conflicting draft that would remove it", () => {
    const branch: triggerscript["effect"] = [
        { type: "v2If", condition: "=", targetType: "value", target: "1", source: "x", indent: 0 },
        { type: "v2EndIndent", indent: 1 },
        { type: "v2Else", indent: 0 },
        { type: "v2Comment", value: "old", indent: 1 },
        { type: "v2EndIndent", indent: 1 },
    ];
    const props = openTriggerEditor({
        comment: "Branch",
        type: "input",
        conditions: [],
        effect: structuredClone(branch),
    });
    editFirstEffect();
    const addElse = document.querySelector<HTMLInputElement>(`input[alt="${language.triggerInputLabels.addElse}"]`)!;
    expect(addElse.checked).toBe(true);
    addElse.click();
    flushSync();

    // Only the body changes. The trigger and selected If keep their identities.
    const newer = { type: "v2Comment", value: "newer", indent: 1 } as const;
    props.value[1].effect[3] = newer;
    flushSync();
    click(button("Save")!);
    expect(props.value[1].effect).toEqual([...branch.slice(0, 3), newer, branch[4]]);
    expect(editorDrafts.records).toMatchObject([{ state: "conflicted", value: { effect: branch[0], addElse: false } }]);
});

it("refuses Save and preserves the edited draft when remote replacement swaps the trigger list, while resolving local reorders by identity", () => {
    vi.useFakeTimers();
    installFlatDatabase({ characters: [] });
    const header: triggerscript = {
        comment: "",
        type: "manual",
        conditions: [],
        effect: [{ type: "v2Header", code: "", indent: 0 }],
    };
    const t1: triggerscript = {
        comment: "Trigger One",
        type: "input",
        conditions: [],
        effect: [{ type: "v2SetVar", operator: "=", var: "a", valueType: "value", value: "one", indent: 0 }],
    };
    const t2: triggerscript = {
        comment: "Trigger Two",
        type: "input",
        conditions: [],
        effect: [{ type: "v2SetVar", operator: "=", var: "b", valueType: "value", value: "two", indent: 0 }],
    };
    const props = reactiveProps({ value: [header, t1, t2], lowLevelAble: true });
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(TriggerV2List, { target, props });
    flushSync();
    click(button(language.edit)!);

    // Open T1's edit form and edit its value.
    editFirstEffect();
    const setField = (expected: string, next: string) => {
        const input = [...document.querySelectorAll<HTMLInputElement>("input")].find((el) => el.value === expected)!;
        input.value = next;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        flushSync();
    };
    setField("a", "a-edited");

    // Local reorder preserving object identity: T2 moves to index 1, T1 moves to index 2.
    props.value = [props.value[0], props.value[2], props.value[1]];
    flushSync();
    click(button("Save")!);

    expect(props.value[1].effect[0]).toMatchObject({ var: "b", value: "two" });
    expect(props.value[2].effect[0]).toMatchObject({ var: "a-edited", value: "one" });
    expect(editorDrafts.records).toHaveLength(0);

    // Now open T2's edit form (at index 1), edit, then remotely replace with cloned objects (new identities).
    click(button("Trigger Two")!);
    editFirstEffect();
    setField("b", "b-stale");

    props.value = [structuredClone(header), structuredClone(t1), structuredClone(t2)];
    flushSync();
    click(button("Save")!);

    // Neither remote trigger is mutated, and the stale draft is preserved in editorDrafts.
    expect(props.value[1].effect[0]).toMatchObject({ var: "a", value: "one" });
    expect(props.value[2].effect[0]).toMatchObject({ var: "b", value: "two" });
    expect(
        editorDrafts.records.some(
            (record) =>
                record.state === "conflicted" &&
                (record.value as { effect?: { var?: string } })?.effect?.var === "b-stale",
        ),
    ).toBe(true);
});

it("refuses add/insert Save after remote replacement, preserves the pending effect, and discards untouched palette previews on Back", () => {
    vi.useFakeTimers();
    installFlatDatabase({ characters: [] });
    const header: triggerscript = {
        comment: "",
        type: "manual",
        conditions: [],
        effect: [{ type: "v2Header", code: "", indent: 0 }],
    };
    const t1: triggerscript = {
        comment: "Trigger One",
        type: "input",
        conditions: [],
        effect: [{ type: "v2SetVar", operator: "=", var: "a", valueType: "value", value: "one", indent: 0 }],
    };
    const props = reactiveProps({ value: [header, t1], lowLevelAble: true });
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(TriggerV2List, { target, props });
    flushSync();
    click(button(language.edit)!);

    // Double-click "..." to open append palette, peek at an effect, and go Back without editing: no leftover draft.
    const add = button("...")!;
    click(add);
    click(add);
    click(button(language.triggerCategories.Control)!);
    click(button(language.triggerDesc.v2SetVar)!);
    click(document.querySelector<HTMLButtonElement>("button:has(.lucide-arrow-left)")!);
    expect(editorDrafts.records).toHaveLength(0);

    // Open append form again, remotely replace the list, and click Save: refused and preserved.
    click(button(language.triggerDesc.v2SetVar)!);
    props.value = [structuredClone(header), structuredClone(t1)];
    flushSync();
    click(button("Save")!);

    expect(props.value[1].effect).toHaveLength(1);
    expect(
        editorDrafts.records.some(
            (record) =>
                record.state === "conflicted" &&
                (record.value as { effect?: { type?: string } })?.effect?.type === "v2SetVar",
        ),
    ).toBe(true);
});

it("asks before the page closes only once a new effect's form is changed", () => {
    const release = vi.fn();
    const hold = vi.fn(() => release);
    onTestFinished(guardEditorDrafts(hold));
    openTriggerEditor(noteTrigger("Notes", note("old")));
    const add = button("...")!;
    click(add);
    click(add);
    click(button(language.triggerCategories.Control)!);
    click(button(language.triggerDesc.v2SetVar)!);
    expect(button("Save")).toBeDefined();
    expect(hold).not.toHaveBeenCalled();

    const field = document.querySelector<HTMLInputElement>('input[type="text"], input:not([type])')!;
    field.value = "typed";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(hold).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();
    click(button("Save")!);
    expect(release).toHaveBeenCalledOnce();
});

it("neither asks before the page closes nor lists a draft after a new effect's form was only opened and left", async () => {
    const hold = vi.fn(() => () => {});
    onTestFinished(guardEditorDrafts(hold));
    openTriggerEditor(noteTrigger("Notes", note("old")));
    const add = button("...")!;
    click(add);
    click(add);
    click(button(language.triggerCategories.Control)!);
    click(button(language.triggerDesc.v2SetVar)!);
    expect(button("Save")).toBeDefined();
    await unmount(instance!);
    instance = null;
    flushSync();
    expect(hold).not.toHaveBeenCalled();
    expect(editorDrafts.records).toEqual([]);
});

it("blocks Delete and Ctrl+C/Ctrl+V of v2EndIndent, allows pasting onto v2EndIndent, supports inner delete, and clamps selection when deleting the last effect", async () => {
    const props = openTriggerEditor({
        comment: "Block Trigger",
        type: "input",
        conditions: [],
        effect: [
            { type: "v2If", condition: "=", targetType: "var", target: "x", source: "1", indent: 0 },
            { type: "v2SetVar", operator: "=", var: "inner", valueType: "value", value: "one", indent: 1 },
            { type: "v2EndIndent", indent: 1 },
            { type: "v2SetVar", operator: "=", var: "after", valueType: "value", value: "two", indent: 0 },
        ],
    });

    const effectButtons = () => [...document.querySelectorAll<HTMLButtonElement>("button.text-purple-500")];
    const pressKey = (key: string, opts: KeyboardEventInit = {}) => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...opts }));
        flushSync();
    };

    // Select v2EndIndent (index 2) and press Delete -> must be blocked.
    click(effectButtons()[2]);
    await confirmed(() => pressKey("Delete"));
    expect(props.value[1].effect).toHaveLength(4);
    expect(props.value[1].effect[2].type).toBe("v2EndIndent");

    // Ctrl+C on v2EndIndent then Ctrl+V on trailing effect -> must not copy/paste standalone v2EndIndent.
    pressKey("c", { ctrlKey: true });
    click(effectButtons()[3]);
    pressKey("v", { ctrlKey: true });
    expect(props.value[1].effect).toHaveLength(4);
    expect(props.value[1].effect.filter((entry) => entry.type === "v2EndIndent")).toHaveLength(1);

    // Copy valid trailing effect, select v2EndIndent, and Ctrl+V -> inserts at end of block before v2EndIndent.
    vi.advanceTimersByTime(600);
    pressKey("c", { ctrlKey: true });
    click(effectButtons()[2]);
    pressKey("v", { ctrlKey: true });
    expect(props.value[1].effect).toHaveLength(5);
    expect(props.value[1].effect[2]).toMatchObject({ type: "v2SetVar", var: "after", indent: 1 });
    expect(props.value[1].effect[3]).toMatchObject({ type: "v2EndIndent", indent: 1 });

    // Normal inner delete removes index 1 without disturbing surrounding block structure.
    click(effectButtons()[1]);
    await confirmed(() => pressKey("Delete"));
    expect(props.value[1].effect.map((entry) => entry.type)).toEqual(["v2If", "v2SetVar", "v2EndIndent", "v2SetVar"]);
    expect(props.value[1].effect[1]).toMatchObject({ var: "after", indent: 1 });

    // Deleting the remaining block and final effects clamps selection to -1 so subsequent keys do not throw.
    for (let i = 0; i < 3; i++) await confirmed(() => pressKey("Delete"));
    expect(props.value[1].effect).toEqual([]);
    expect(() => {
        pressKey("c", { ctrlKey: true });
        pressKey("Delete");
    }).not.toThrow();
});

it.each(["trigger", "effect"])(
    "leaves keys in the Name input to the input and keeps them as shortcuts outside it, in the %s list",
    (selected) => {
        const [a, b, c] = [note("A"), note("B"), note("C")];
        const triggers = [noteTrigger("First"), noteTrigger("Second", a, b, c), noteTrigger("Third")];
        const props = openTriggerEditor(...triggers);
        click(button("Second")!);
        if (selected === "effect") click(effectRows()[1]);

        for (const [key, init] of [
            ["c", { ctrlKey: true }],
            ["v", { ctrlKey: true }],
            ["Delete", {}],
            ["ArrowUp", {}],
            ["ArrowDown", {}],
            ["ArrowUp", { altKey: true }],
            ["ArrowDown", { altKey: true }],
        ] as const) {
            const event = press(inputWith("Second"), key, init);
            expect(event.defaultPrevented, key).toBe(false);
            expect(props.value.slice(1), key).toEqual(triggers);
        }

        // The moved row is the one selected before: the keys in the input did not move the selection.
        expect(press(document.body, "ArrowUp", { altKey: true }).defaultPrevented).toBe(true);
        expect(props.value.slice(1)).toEqual(
            selected === "effect"
                ? [triggers[0], noteTrigger("Second", b, a, c), triggers[2]]
                : [triggers[1], triggers[0], triggers[2]],
        );
        press(document.body, "c", { ctrlKey: true });
        press(document.body, "v", { ctrlKey: true });
        expect(selected === "effect" ? props.value[2].effect : props.value.slice(1)).toHaveLength(4);
    },
);

it("keeps the list open on Escape from the Name input, and leaves the effect form on Escape from its input", () => {
    openTriggerEditor(noteTrigger("First", { type: "v2GetLorebookCountNew", outputVar: "count", indent: 0 }));
    press(inputWith("First"), "Escape");
    expect(button("First")).toBeDefined();

    editFirstEffect();
    expect(button("First")).toBeUndefined();
    // This one only ends a Korean syllable.
    press(inputWith("count"), "Escape", { isComposing: true });
    expect(button("First")).toBeUndefined();
    press(inputWith("count"), "Escape");
    expect(button("First")).toBeDefined();

    press(document.body, "Escape");
    expect(button("First")).toBeUndefined();
});

it("edits the output variable of the deprecated lorebook count effect", () => {
    const props = openTriggerEditor(noteTrigger("Count", { type: "v2GetLorebookCount", outputVar: "old", indent: 0 }));
    editFirstEffect();
    const field = inputWith("old");
    expect(field).toBeDefined();
    field.value = "renamed";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    click(button("Save")!);
    expect(props.value[1].effect).toEqual([{ type: "v2GetLorebookCount", outputVar: "renamed", indent: 0 }]);
});

it.each([
    ["v2Else", "ArrowUp"],
    ["v2Else", "ArrowDown"],
    ["v2Header", "ArrowUp"],
    ["v2Header", "ArrowDown"],
] as const)("does not swap a %s row with its same-indent neighbor on Alt+%s", (type, key) => {
    const structural: triggerscript["effect"][number] =
        type === "v2Else" ? { type, indent: 0 } : { type, code: "", indent: 0 };
    const effects = [note("Above"), structural, note("Below")];
    const props = openTriggerEditor(noteTrigger("Damaged", ...effects));
    // The neighbor moves toward the row, then the row itself moves.
    for (const index of [key === "ArrowUp" ? 2 : 0, 1]) {
        click(effectRows()[index]);
        press(document.body, key, { altKey: true });
        expect(props.value[1].effect).toEqual(effects);
    }
});

const ifRow = { type: "v2If", condition: "=", targetType: "value", target: "1", source: "x", indent: 0 } as const;
const loopRow = { type: "v2Loop", indent: 0 } as const;
const elseRow = (indent: number) => ({ type: "v2Else", indent }) as const;
const closeRow = (indent: number) => ({ type: "v2EndIndent", indent }) as const;
const blockDeletions: [string, triggerscript["effect"], triggerscript["effect"]][] = [
    [
        "an If with its paired Else, outdenting both bodies",
        [ifRow, note("then", 1), closeRow(1), elseRow(0), note("else", 1), closeRow(1), note("after")],
        [note("then"), note("else"), note("after")],
    ],
    [
        "a Loop but not the Else after it",
        [loopRow, note("body", 1), closeRow(1), elseRow(0), note("else", 1), closeRow(1), note("after")],
        [note("body"), elseRow(0), note("else", 1), closeRow(1), note("after")],
    ],
    [
        "an If but not an Else of another indent after it",
        [ifRow, note("then", 1), closeRow(1), elseRow(1), note("else", 2), closeRow(2), note("after")],
        [note("then"), elseRow(1), note("else", 2), closeRow(2), note("after")],
    ],
];
it.each(blockDeletions)("deletes %s", async (_, effects, remaining) => {
    const props = openTriggerEditor(noteTrigger("Branch", ...effects));
    click(effectRows()[0]);
    await confirmed(() => press(document.body, "Delete"));
    expect(props.value[1].effect).toEqual(remaining);
});

describe.each(["character", "module"] as const)("in a trigger of a stored %s", (owner) => {
    it.each(blockDeletions)("deletes %s", async (_, effects, remaining) => {
        const stored = openStoredTriggerEditor(owner, noteTrigger("Branch", ...effects));
        click(effectRows()[0]);
        await confirmed(() => press(document.body, "Delete"));
        expect(stored()).toEqual(remaining);
    });

    it("closes an effect's form once its Delete button removed the effect", async () => {
        const stored = openStoredTriggerEditor(owner, noteTrigger("Notes", note("A"), note("B")));
        editFirstEffect();
        await confirmed(() => click(button("Delete")!));
        expect(stored()).toEqual([note("B")]);
        expect(button("Delete")).toBeUndefined();
    });
});

/** Rows an older version left when it deleted only the opening row of a block. */
describe("rows without the row that opened their block", () => {
    const loopEnd = { ...closeRow(1), endOfLoop: true };

    it.each<[string, triggerscript["effect"], number, triggerscript["effect"]]>([
        [
            "the closing row of a loop",
            [note("before"), note("body", 1), loopEnd, note("after")],
            2,
            [note("before"), note("body"), note("after")],
        ],
        [
            "a closing row around a block that is whole",
            [{ ...ifRow, indent: 1 }, note("then", 2), closeRow(2), note("body", 1), loopEnd, note("after")],
            4,
            [ifRow, note("then", 1), closeRow(1), note("body"), note("after")],
        ],
        [
            "a closing row below a block that is whole",
            [loopRow, note("loop", 1), loopEnd, note("body", 1), loopEnd, note("after")],
            4,
            [loopRow, note("loop", 1), loopEnd, note("body"), note("after")],
        ],
        [
            "a closing row inside a block that is whole",
            [ifRow, note("body", 2), closeRow(2), note("then", 1), closeRow(1)],
            2,
            [ifRow, note("body", 1), note("then", 1), closeRow(1)],
        ],
        [
            "an Else",
            [note("then"), elseRow(0), note("else", 1), closeRow(1), note("after")],
            1,
            [note("then"), note("else"), note("after")],
        ],
    ])("can be deleted: %s", async (_, effects, index, remaining) => {
        const stored = openStoredTriggerEditor("character", noteTrigger("Leftover", ...effects));
        click(effectRows()[index]);
        await confirmed(() => press(document.body, "Delete"));
        expect(stored()).toEqual(remaining);
    });

    it("offers only Remove in the menu of such a closing row, and nothing in that of a block's own", () => {
        openStoredTriggerEditor("character", noteTrigger("Leftover", loopRow, loopEnd, note("body", 1), loopEnd));
        const offered = (row: number) => {
            openMenu(effectRows()[row]);
            const labels = [language.copy, language.remove, language.paste].filter((label) => button(label));
            click(document.body as unknown as HTMLButtonElement);
            return labels;
        };
        expect(offered(3)).toEqual([language.remove, language.paste]);
        expect(offered(1)).toEqual([language.paste]);
    });
});

describe("saving an If without its Else", () => {
    const branch = (...body: triggerscript["effect"]): triggerscript["effect"] => [
        ifRow,
        note("then", 1),
        closeRow(1),
        elseRow(0),
        ...body,
        closeRow(1),
        note("after"),
    ];
    const addElse = () =>
        document.querySelector<HTMLInputElement>(`input[alt="${language.triggerInputLabels.addElse}"]`)!;
    function untickAddElse() {
        addElse().click();
        flushSync();
        expect(addElse().checked).toBe(false);
    }
    const save = () => click(button("Save")!);

    it("asks before the effects in the Else go, and ticks Add Else again on no", async () => {
        const effects = branch({ type: "v2Loop", indent: 1 }, note("else", 2), closeRow(2));
        const props = openTriggerEditor(noteTrigger("Branch", ...effects));
        editFirstEffect();
        untickAddElse();
        vi.mocked(alertConfirm).mockClear();
        await settled(save);
        expect.soft(props.value[1].effect).toEqual(effects);
        expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(language.triggerElseRemoveConfirm(2));
        expect(addElse().checked).toBe(true);

        untickAddElse();
        await confirmed(save);
        expect(props.value[1].effect).toEqual([ifRow, note("then", 1), closeRow(1), note("after")]);
        expect(button("Branch")).toBeDefined();
    });

    it("keeps the Else and the edited form when another device changes the If before the answer", async () => {
        const effects = branch(note("else", 1));
        const props = openTriggerEditor(noteTrigger("Branch", ...effects));
        editFirstEffect();
        untickAddElse();
        await confirmed(() => {
            save();
            props.value = structuredClone([noteTrigger("Header"), noteTrigger("Branch", ...effects)]);
        });
        expect(props.value[1].effect).toEqual(effects);
        expect(editorDrafts.records).toMatchObject([{ state: "conflicted", value: { addElse: false } }]);
    });

    it("saves nothing when the form of another If was opened before the answer", async () => {
        const effects = [...branch(note("first", 1)), ...branch(note("second", 1))];
        const props = openTriggerEditor(noteTrigger("Branch", ...effects));
        editFirstEffect();
        untickAddElse();
        await confirmed(() => {
            save();
            click(document.querySelector<HTMLButtonElement>("button:has(.lucide-arrow-left)")!);
            openForm(effectRows()[7]);
            untickAddElse();
        });
        expect(props.value[1].effect).toEqual(effects);
    });

    it("drops an empty Else without a question", () => {
        const props = openTriggerEditor(noteTrigger("Branch", ...branch()));
        editFirstEffect();
        untickAddElse();
        vi.mocked(alertConfirm).mockClear();
        save();
        expect(alertConfirm).not.toHaveBeenCalled();
        expect(props.value[1].effect).toEqual([ifRow, note("then", 1), closeRow(1), note("after")]);
    });
});

const namesOf = (triggers: triggerscript[]) => triggers.slice(1).map((trigger) => trigger?.comment);
const valuesOf = (trigger: triggerscript) => trigger.effect.map((effect) => (effect as { value: string }).value);
/** The list as another device's change delivers it: the same rows as new objects. */
const received = (...triggers: triggerscript[]) => structuredClone([noteTrigger("Header"), ...triggers]);

/** Picks `first` to `last` as a click and a Shift+click do. */
function pick(first: string, last: string) {
    click(button(first)!);
    button(last)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
    flushSync();
}

describe("rows picked before the list changes", () => {
    const highlighted = () =>
        [...document.querySelectorAll(".trigger-item.bg-selected")].map((row) => row.textContent?.trim());

    /** Drops the row `name` on the slot above the row `target`. */
    function drag(name: string, target: string) {
        const dataTransfer = new DataTransfer();
        // happy-dom has no drag preview and does not install dataTransfer from DragEventInit.
        dataTransfer.setDragImage = () => {};
        const dispatch = (node: Element, type: string) => {
            const event = new MouseEvent(type, { bubbles: true, cancelable: true });
            Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
            node.dispatchEvent(event);
            flushSync();
        };
        const source = button(name)!;
        dispatch(source, "dragstart");
        vi.advanceTimersByTime(0);
        dispatch(button(target)!.previousElementSibling!, "drop");
        dispatch(source, "dragend");
    }

    it.each([
        ["a drag", () => drag("Seven", "Two"), ["One", "Seven", "Two", "Six", "Eight"]],
        [
            "Alt+Arrow",
            () => {
                press(document.body, "ArrowUp");
                press(document.body, "ArrowDown", { altKey: true });
            },
            ["One", "Two", "Six", "Seven", "Eight"],
        ],
    ] as const)(
        "stay the ones that Remove deletes after %s moves another trigger past them",
        async (_, move, remaining) => {
            const names = ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"];
            const props = openTriggerEditor(...names.map((name) => noteTrigger(name)));
            pick("Three", "Five");
            move();
            expect.soft(highlighted()).toEqual(["Three", "Four", "Five"]);
            openMenu(button("Four")!);
            await confirmed(() => click(button(language.remove)!));
            expect(namesOf(props.value)).toEqual(remaining);
        },
    );

    it("let Remove delete nothing once another device replaced them", async () => {
        const triggers = [noteTrigger("One"), noteTrigger("Two"), noteTrigger("Three")];
        const props = openTriggerEditor(...triggers);
        openMenu(button("Two")!);
        props.value = received(noteTrigger("New"), ...triggers);
        flushSync();
        await confirmed(() => click(button(language.remove)!));
        expect(namesOf(props.value)).toEqual(["New", "One", "Two", "Three"]);
    });

    it("leave no empty entry behind when some of them are gone at the drop", () => {
        const triggers = [noteTrigger("One"), noteTrigger("Two"), noteTrigger("Three"), noteTrigger("Four")];
        const props = openTriggerEditor(...triggers);
        pick("Two", "Four");
        props.value = received(...triggers.slice(0, 2));
        flushSync();
        drag("Two", "One");
        expect(namesOf(props.value)).toEqual(["Two", "One"]);
    });

    it.each([
        [
            "the effect after a new one came in above it",
            (props: { value: triggerscript[] }) => void props.value[1].effect.unshift(note("New")),
            ["New", "A", "C"],
        ],
        [
            "nothing after another device replaced the effects",
            (props: { value: triggerscript[] }) =>
                void (props.value = received(noteTrigger("First", note("New"), note("A"), note("B"), note("C")))),
            ["New", "A", "B", "C"],
        ],
    ] as const)("let the Delete key remove %s", async (_, change, remaining) => {
        const props = openTriggerEditor(noteTrigger("First", note("A"), note("B"), note("C")));
        click(effectRows()[1]);
        change(props);
        flushSync();
        await confirmed(() => press(document.body, "Delete"));
        expect(valuesOf(props.value[1])).toEqual(remaining);
    });

    it("are dropped when the editor moves to another character, also after the way back", async () => {
        const props = openTriggerEditor(noteTrigger("First", note("A"), note("B")), noteTrigger("Second"));
        props.popupEditorContext = "one";
        flushSync();
        const own = props.value;
        click(effectRows()[1]);

        props.value = received(noteTrigger("Other", note("X"), note("Y")));
        props.popupEditorContext = "two";
        flushSync();
        await confirmed(() => press(document.body, "Delete"));
        expect(valuesOf(props.value[1])).toEqual(["X", "Y"]);

        props.value = own;
        props.popupEditorContext = "one";
        flushSync();
        expect(highlighted()).toEqual([]);
        await confirmed(() => press(document.body, "Delete"));
        expect(valuesOf(props.value[1])).toEqual(["A", "B"]);
    });
});

describe("the question before deleting", () => {
    const removeFromMenu = (row: () => HTMLElement) => () => {
        openMenu(row());
        click(button(language.remove)!);
    };
    const pressDelete = () => press(document.body, "Delete");
    const clickFormDelete = () => click(button("Delete")!);
    const branch: triggerscript["effect"] = [
        ifRow,
        note("then", 1),
        { type: "v2Loop", indent: 1 },
        note("deep", 2),
        closeRow(2),
        closeRow(1),
        elseRow(0),
        note("else", 1),
        closeRow(1),
    ];
    const [one, two, unnamed, four] = [
        noteTrigger("One", ...branch),
        noteTrigger("Two"),
        noteTrigger(""),
        noteTrigger("Four"),
    ];
    const withEffects = (...effect: triggerscript["effect"]) => [{ ...one, effect }, two, unnamed, four];

    it.each<[string, () => unknown, () => unknown, () => string, triggerscript[]]>([
        [
            "a trigger",
            () => {},
            removeFromMenu(() => button("Two")!),
            () => language.triggerRemoveConfirm("Two"),
            [one, unnamed, four],
        ],
        [
            "a trigger without a name",
            () => {},
            removeFromMenu(() => button("Unnamed Trigger")!),
            () => language.triggerRemoveConfirm("Unnamed Trigger"),
            [one, two, four],
        ],
        [
            "several triggers",
            () => pick("Two", "Four"),
            removeFromMenu(() => button("Two")!),
            () => language.triggerRemoveSelectedConfirm(3),
            [one],
        ],
        [
            "an effect from the menu",
            () => {},
            removeFromMenu(() => effectRows()[1]),
            () => language.triggerEffectRemoveConfirm(language.triggerDesc.v2Comment, 0),
            withEffects(branch[0], ...branch.slice(2)),
        ],
        [
            "an If with the Delete key, counting both branches",
            () => click(effectRows()[0]),
            pressDelete,
            () => language.triggerEffectRemoveConfirm(language.triggerDesc.v2If, 4),
            withEffects(note("then"), { type: "v2Loop", indent: 0 }, note("deep", 1), closeRow(1), note("else")),
        ],
        [
            "an Else with the Delete key",
            () => click(effectRows()[6]),
            pressDelete,
            () => language.triggerEffectRemoveConfirm(language.triggerDesc.v2Else, 1),
            withEffects(...branch.slice(0, 6), note("else")),
        ],
        [
            "a loop with the button in its form",
            () => openForm(effectRows()[2]),
            clickFormDelete,
            () => language.triggerEffectRemoveConfirm(language.triggerDesc.v2Loop, 1),
            withEffects(...branch.slice(0, 2), note("deep", 1), ...branch.slice(5)),
        ],
    ])("names %s and deletes only on yes", async (_, prepare, remove, question, remaining) => {
        const triggers = [one, two, unnamed, four];
        const props = openTriggerEditor(...triggers);
        prepare();
        vi.mocked(alertConfirm).mockClear();
        await settled(remove);
        expect.soft(props.value.slice(1)).toEqual(triggers);
        expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(question());

        await confirmed(remove);
        expect(props.value.slice(1)).toEqual(remaining);
    });

    describe.each<[string, () => unknown, () => unknown, () => unknown, string[], string[]]>([
        [
            "the picked triggers",
            () => pick("Two", "Three"),
            removeFromMenu(() => button("Two")!),
            () => click(button("Four")!),
            ["New", "One", "Four"],
            ["A", "B", "C"],
        ],
        [
            "the picked effect",
            () => click(effectRows()[1]),
            pressDelete,
            () => click(effectRows()[2]),
            ["New", "One", "Two", "Three", "Four"],
            ["A", "C"],
        ],
        [
            "the effect of the open form",
            () => openForm(effectRows()[1]),
            clickFormDelete,
            () => {
                click(document.querySelector<HTMLButtonElement>("button:has(.lucide-arrow-left)")!);
                openForm(effectRows()[2]);
            },
            ["New", "One", "Two", "Three", "Four"],
            ["A", "C"],
        ],
    ])("about %s", (_, prepare, remove, pickAnother, names, values) => {
        const triggers = [
            noteTrigger("One", note("A"), note("B"), note("C")),
            noteTrigger("Two"),
            noteTrigger("Three"),
            noteTrigger("Four"),
        ];
        /** Raises the question, changes something while it is open, then answers yes. */
        async function changeWhileAsked(change: () => unknown) {
            let answer!: (yes: boolean) => void;
            vi.mocked(alertConfirm).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
            remove();
            await change();
            flushSync();
            await settled(() => answer(true));
        }

        it("still means the same rows when another one comes in above them before the answer", async () => {
            const props = openTriggerEditor(...triggers);
            prepare();
            await changeWhileAsked(() => props.value.splice(1, 0, noteTrigger("New")));
            expect(namesOf(props.value)).toEqual(names);
            expect(valuesOf(props.value[2])).toEqual(values);
        });

        it("deletes nothing when another device replaces the list before the answer", async () => {
            const props = openTriggerEditor(...triggers);
            prepare();
            await changeWhileAsked(() => (props.value = received(...triggers)));
            expect(props.value.slice(1)).toEqual(triggers);
        });

        it("deletes nothing when another row was picked before the answer", async () => {
            const props = openTriggerEditor(...triggers);
            prepare();
            await changeWhileAsked(pickAnother);
            expect(props.value.slice(1)).toEqual(triggers);
        });

        it("deletes nothing when the editor is gone before the answer", async () => {
            const props = openTriggerEditor(...triggers);
            prepare();
            await changeWhileAsked(() => unmount(instance!));
            instance = null;
            expect(props.value.slice(1)).toEqual(triggers);
        });
    });

    it("leaves the last trigger when the others are gone before the answer", async () => {
        const props = openTriggerEditor(noteTrigger("One"), noteTrigger("Two"), noteTrigger("Three"));
        pick("Two", "Three");
        await confirmed(() => {
            removeFromMenu(() => button("Two")!)();
            props.value.splice(1, 1);
        });
        expect(namesOf(props.value)).toEqual(["Two", "Three"]);
    });
});

it.each<[string, KeyboardEventInit, string, string[], string[]]>([
    ["Delete", {}, "effect", ["First", "Second"], ["A", "B", "D"]],
    ["v", { ctrlKey: true }, "effect", ["First", "Second"], ["A", "B", "C", "C", "D"]],
    ["v", { ctrlKey: true }, "trigger", ["First", "First", "Second"], ["A", "B", "C", "D"]],
])("acts once while %s %j is held in the %s list", async (key, init, list, names, values) => {
    const props = openTriggerEditor(
        noteTrigger("First", note("A"), note("B"), note("C"), note("D")),
        noteTrigger("Second"),
    );
    click(list === "effect" ? effectRows()[2] : button("First")!);
    press(document.body, "c", { ctrlKey: true });
    for (const repeat of [false, true, true]) {
        await confirmed(() => expect(press(document.body, key, { ...init, repeat }).defaultPrevented).toBe(true));
    }
    expect(namesOf(props.value)).toEqual(names);
    expect(valuesOf(props.value[1])).toEqual(values);
});

describe("returning to the trigger list", () => {
    /** Opens the palette from effect "B" of "Second", then goes back, leaving the delayed restore pending. */
    function returnFromPalette() {
        const props = reactiveProps({
            value: [noteTrigger("Header"), noteTrigger("First"), noteTrigger("Second", note("A"), note("B"))],
        });
        // The restore checks its saved positions against the list, so a restore that runs reads the prop.
        const read = vi.fn(() => props.value);
        vi.useFakeTimers();
        installFlatDatabase({ characters: [] });
        target = document.createElement("div");
        document.body.append(target);
        instance = mount(TriggerV2List, {
            target,
            props: {
                get value() {
                    return read();
                },
                set value(next) {
                    props.value = next;
                },
            },
        });
        flushSync();
        click(button(language.edit)!);
        click(button("Second")!);
        openPalette();
        // Past the double-click window, so the next click on the row only selects it.
        vi.advanceTimersByTime(1000);
        click(document.querySelector<HTMLButtonElement>("button:has(.lucide-arrow-left)")!);
        return { props, read };
    }
    function openPalette() {
        click(effectRows()[1]);
        click(effectRows()[1]);
        expect(button("Second")).toBeUndefined();
    }

    it("keeps the trigger and the effect selected once the restore ran", async () => {
        const { props, read } = returnFromPalette();
        read.mockClear();
        vi.advanceTimersByTime(1000);
        flushSync();
        expect(read).toHaveBeenCalled();
        expect(inputWith("Second")).toBeDefined();
        await confirmed(() => press(document.body, "Delete"));
        expect(props.value[2].effect).toEqual([note("A")]);
    });

    it.each(["a newer switch to the palette", "unmount"])("runs no restore after %s", async (end) => {
        const { read } = returnFromPalette();
        if (end === "unmount") {
            await unmount(instance!);
            instance = null;
        } else {
            openPalette();
        }
        read.mockClear();
        vi.advanceTimersByTime(1000);
        flushSync();
        expect(read).not.toHaveBeenCalled();
    });
});

// Last in the file: the app's key listeners cannot be taken off again.
describe("with the app's keys installed", () => {
    beforeAll(() => initHotkey());
    afterEach(() => settingsOpen.set(false));

    it("closes one layer of the editor per Escape, never Settings behind it", () => {
        openTriggerEditor(noteTrigger("First", note("A")));
        settingsOpen.set(true);

        effectRows()[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        flushSync();
        expect(button(language.paste)).toBeDefined();
        press(effectRows()[0], "Escape");
        expect(get(settingsOpen)).toBe(true);
        expect(button(language.paste)).toBeUndefined();
        expect(button("First")).toBeDefined();

        click(effectRows()[0]);
        click(effectRows()[0]);
        expect(button("First")).toBeUndefined();
        press(button(language.triggerDesc.v2Comment)!, "Escape");
        expect(button("First")).toBeDefined();

        // The drop-down and the Name input keep the list open, and Settings too.
        press(document.querySelector("select")!, "Escape");
        press(inputWith("First"), "Escape");
        expect(button("First")).toBeDefined();
        expect(get(settingsOpen)).toBe(true);

        press(button("First")!, "Escape");
        expect(button("First")).toBeUndefined();
        expect(get(settingsOpen)).toBe(true);

        // With the editor closed the key belongs to Settings again.
        press(document.body, "Escape");
        expect(get(settingsOpen)).toBe(false);
    });

    it.each([
        [
            "a message window",
            () => void alertStore.open({ type: "normal", msg: "Saved" }),
            () => alertStore.hasDialogs(),
        ],
        [
            "the terminal notice",
            () => (terminalNotice as Writable<string | null>).set("Restored"),
            () => get(terminalNotice) !== null,
        ],
        ["a picker list", () => openPersonaList.set(true), () => get(openPersonaList) !== false],
    ] as const)("leaves the lists and the editor alone while %s is on top", (_, open, isOpen) => {
        const triggers = [
            noteTrigger("First"),
            noteTrigger("Second", note("A"), note("B"), note("C")),
            noteTrigger("Third"),
        ];
        const props = openTriggerEditor(...triggers);
        const keys = [
            ["Delete", {}],
            ["c", { ctrlKey: true }],
            ["v", { ctrlKey: true }],
            ["ArrowUp", { altKey: true }],
            ["ArrowDown", { altKey: true }],
        ] as const;
        click(button("Second")!);
        for (const row of [effectRows()[1], button("Second")!]) {
            click(row);
            press(document.body, "c", { ctrlKey: true });
            open();
            expect(isOpen()).toBe(true);
            for (const [key, init] of keys) {
                const event = press(document.body, key, init);
                expect(props.value.slice(1), key).toEqual(triggers);
                expect(event.defaultPrevented, key).toBe(false);
            }
            press(document.body, "Escape");
            (terminalNotice as Writable<string | null>).set(null);
            expect(isOpen()).toBe(false);
            vi.advanceTimersByTime(NEXT_DIALOG_GAP_MS);
            expect(button("Second")).toBeDefined();
        }
        // The list takes its keys again.
        press(document.body, "v", { ctrlKey: true });
        expect(props.value.slice(1)).toHaveLength(4);
    });
});
