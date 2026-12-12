// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import { reactiveProps } from "src/lib/UI/tests/reactiveProps.svelte";

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { language } from "src/lang";
import { alertError } from "src/ts/alert";
import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import type { triggerscript } from "../../../../shared/triggers.ts";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import TriggerV2List from "./TriggerV2List.svelte";

let instance: ReturnType<typeof mount>;
let target: HTMLDivElement;
afterEach(async () => {
    await unmount(instance);
    target.remove();
    for (const draft of [...editorDrafts.records]) discardEditorDraft(draft.id);
    vi.restoreAllMocks();
    vi.useRealTimers();
});
const button = (text: string) =>
    [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);
function click(node: HTMLButtonElement) {
    node.click();
    flushSync();
}

function openTriggerEditor(...triggers: triggerscript[]) {
    vi.useFakeTimers();
    installFlatDatabase({ characters: [] });
    const header: triggerscript = {
        comment: "",
        type: "manual",
        conditions: [],
        effect: [{ type: "v2Header", code: "", indent: 0 }],
    };
    const props = reactiveProps({ value: [header, ...triggers] });
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(TriggerV2List, { target, props });
    flushSync();
    click(button(language.edit)!);
    return props;
}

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
    await uploadTriggers([
        { ...existing, comment: "Valid" },
        { ...existing, comment: "Invalid", effect: [invalid] },
    ]);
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
    await uploadTriggers([uploaded]);
    expect(props.value[2]).toEqual(uploaded);
    click(button("Imported")!);
    const rows = document.querySelectorAll<HTMLButtonElement>("button.text-purple-500");
    expect(rows[1].textContent).toContain("futureEffect");
    expect(rows[2].querySelector("div")!.style.marginLeft).toBe("1rem");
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
    (invalid) => {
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
        click(button(language.remove)!);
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
    // happy-dom doesn't match :checked on options. Svelte reads it on change.
    const query = select.querySelector.bind(select);
    const checked = vi
        .spyOn(select, "querySelector")
        .mockImplementation((selector) =>
            selector === ":checked" ? select.options[select.selectedIndex] : query(selector),
        );
    select.value = " Child ";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    checked.mockRestore();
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
    const openEffectEdit = () => {
        const effectBtn = document.querySelector<HTMLButtonElement>("button.text-purple-500")!;
        effectBtn.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        flushSync();
        const edit = [...document.querySelectorAll("button")]
            .filter((node) => node.textContent?.trim() === language.edit)
            .at(-1)!;
        click(edit);
    };
    openEffectEdit();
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
    openEffectEdit();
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

it("blocks Delete and Ctrl+C/Ctrl+V of v2EndIndent, allows pasting a valid effect onto v2EndIndent, and supports normal inner delete", () => {
    vi.useFakeTimers();
    installFlatDatabase({ characters: [] });
    const header: triggerscript = {
        comment: "",
        type: "manual",
        conditions: [],
        effect: [{ type: "v2Header", code: "", indent: 0 }],
    };
    const t1: triggerscript = {
        comment: "Block Trigger",
        type: "input",
        conditions: [],
        effect: [
            { type: "v2If", condition: "=", targetType: "var", target: "x", source: "1", indent: 0 },
            { type: "v2SetVar", operator: "=", var: "inner", valueType: "value", value: "one", indent: 1 },
            { type: "v2EndIndent", indent: 1 },
            { type: "v2SetVar", operator: "=", var: "after", valueType: "value", value: "two", indent: 0 },
        ],
    };
    const props = reactiveProps({ value: [header, t1], lowLevelAble: true });
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(TriggerV2List, { target, props });
    flushSync();
    click(button(language.edit)!);

    const effectButtons = () => [...document.querySelectorAll<HTMLButtonElement>("button.text-purple-500")];
    const pressKey = (key: string, opts: KeyboardEventInit = {}) => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...opts }));
        flushSync();
    };

    // Select v2EndIndent (index 2) and press Delete -> must be blocked.
    click(effectButtons()[2]);
    pressKey("Delete");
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
    pressKey("Delete");
    expect(props.value[1].effect.map((entry) => entry.type)).toEqual(["v2If", "v2SetVar", "v2EndIndent", "v2SetVar"]);
    expect(props.value[1].effect[1]).toMatchObject({ var: "after", indent: 1 });
});

it("clamps selectedEffectIndex to -1 when deleting the last effect so subsequent keys do not throw", () => {
    vi.useFakeTimers();
    installFlatDatabase({ characters: [] });
    const header: triggerscript = {
        comment: "",
        type: "manual",
        conditions: [],
        effect: [{ type: "v2Header", code: "", indent: 0 }],
    };
    const t1: triggerscript = {
        comment: "Single Effect",
        type: "input",
        conditions: [],
        effect: [{ type: "v2SetVar", operator: "=", var: "only", valueType: "value", value: "1", indent: 0 }],
    };
    const props = reactiveProps({ value: [header, t1], lowLevelAble: true });
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(TriggerV2List, { target, props });
    flushSync();
    click(button(language.edit)!);

    const effectBtn = document.querySelector<HTMLButtonElement>("button.text-purple-500")!;
    click(effectBtn);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    flushSync();

    expect(props.value[1].effect).toEqual([]);
    expect(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true }));
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
        flushSync();
    }).not.toThrow();
});
