// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import { reactiveProps } from "src/lib/UI/tests/reactiveProps.svelte";

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { language } from "src/lang";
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
