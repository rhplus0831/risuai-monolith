// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { get } from "svelte/store";
import Sortable from "sortablejs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeSelect } from "src/lib/UI/tests/changeSelect";

const io = vi.hoisted(() => ({ selectSingleFile: vi.fn<typeof import("src/ts/util").selectSingleFile>() }));
vi.mock("src/ts/util", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/util")>()),
    selectSingleFile: io.selectSingleFile,
}));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { downloadFile } from "src/ts/globalApi.svelte";
import { ReloadGUIPointer } from "src/ts/stores.svelte";
import * as sync from "src/ts/storage/resourceSync.svelte";
import { language } from "src/lang";
import { alertConfirm, alertError } from "src/ts/alert";
import type { customscript } from "src/ts/storage/database.svelte";
import { activePreset, settings } from "src/ts/storage/settingsViews.svelte";
import { characterList, selectedCharacter } from "src/ts/storage/characterStore.svelte";
import { selectCharacter, selectPreset } from "src/ts/storage/selection.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { runRegexScripts } from "../../../../shared/scripts/regex.ts";
import RegexList from "./RegexList.svelte";

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLDivElement;
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}
const regex = (name: string) => ({ comment: name, in: name, out: name, type: "editoutput" as const });
function install() {
    installFlatDatabaseWithChats({
        characters: ["a", "b"].map((chaId) => ({
            chaId,
            type: "character",
            name: chaId,
            chats: [{ id: `${chaId}-chat`, name: chaId, message: [], localLore: [], note: "" }],
            customscript: [regex(chaId)],
        })),
        botPresets: ["p1", "p2"].map((id) => ({ id, name: id, regex: [regex(id)] })),
    });
    target = document.createElement("div");
    document.body.append(target);
}
afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    target.remove();
    vi.restoreAllMocks();
});

function mountPreset(rows?: unknown[]) {
    install();
    selectPreset("p1");
    if (rows) activePreset.regex = rows as customscript[];
    const setValue = vi.fn((next: typeof activePreset.regex) => {
        activePreset.regex = next;
    });
    instance = mount(RegexList, {
        target,
        props: {
            buttons: true,
            get value() {
                return activePreset.regex;
            },
            set value(next) {
                setValue(next);
            },
            get popupEditorContext() {
                return activePreset.id;
            },
        },
    });
    flushSync();
    return setValue;
}

function click(label: string) {
    [...target.querySelectorAll("button")].find((button) => button.textContent.trim() === label)!.click();
    flushSync();
}

async function upload(data: unknown) {
    io.selectSingleFile.mockResolvedValueOnce({
        name: "scripts.json",
        data: new TextEncoder().encode(JSON.stringify({ type: "regex", data })),
    });
    target.querySelector<HTMLButtonElement>("button:has(.lucide-hard-drive-upload)")!.click();
    await tick();
    await tick();
    flushSync();
}

it("exports the current preset's scripts in editor order", () => {
    const rows = [regex("last"), regex("first")];
    mountPreset(rows);
    target.querySelector<HTMLButtonElement>("button:has(.lucide-download)")!.click();
    expect(downloadFile).toHaveBeenCalledExactlyOnceWith(
        "regexscript_export.json",
        Buffer.from(JSON.stringify({ type: "regex", data: rows })),
    );
});

it("refuses the whole regex file when the list or any row is malformed", async () => {
    const write = mountPreset([regex("kept")]);
    const list = activePreset.regex;
    for (const data of [
        "abc",
        [regex("prefix"), null],
        [{ ...regex("bad"), in: 42 }],
        [{ ...regex("bad"), out: {} }],
        [{ ...regex("bad"), type: null }],
        [{ ...regex("bad"), comment: [] }],
        [{ ...regex("bad"), flag: true }],
        [{ ...regex("bad"), ableFlag: "false" }],
    ]) {
        vi.mocked(alertError).mockClear();
        await upload(data);
        expect(alertError).toHaveBeenCalledExactlyOnceWith(language.errors.noData);
        expect(write).not.toHaveBeenCalled();
        expect(activePreset.regex).toBe(list);
        expect(activePreset.regex).toEqual([regex("kept")]);
    }
});

it("imports unnamed rows with a blank name and keeps custom flags and unknown script modes", async () => {
    mountPreset([]);
    const unnamed = { type: "editoutput", in: "a", out: "b" };
    const other = { ...unnamed, type: "extension", ableFlag: true, flag: "g<cbs>" };
    await upload([unnamed, { ...other, comment: null }]);
    expect(activePreset.regex).toEqual([
        { ...unnamed, comment: "" },
        { ...other, comment: "" },
    ]);
    expect(target.textContent).toContain(language.unnamedRegexScript);
});

it.each([undefined, null, 42])("edits an existing row with comment %j and a missing enabled flag", (comment) => {
    const row = { ...regex("old"), comment, ableFlag: true };
    mountPreset([row]);
    click(language.unnamedRegexScript);
    click("FLAGS");
    expect(activePreset.regex).toEqual([row]);
    click("Case Insensitive (i)");
    const name = target.querySelector<HTMLInputElement>('input[type="text"]')!;
    name.value = "renamed";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(activePreset.regex).toEqual([{ ...row, comment: "renamed", flag: "gi" }]);
});

it.each([false, true])(
    "restores drag sorting after deleting a script (open = %s) and toggling its neighbor",
    async (open) => {
        mountPreset([regex("first"), regex("second")]);
        const list = target.querySelector<HTMLElement>("[data-risu-idx]")!.parentElement!;
        if (open) click("first");
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        list.querySelector<HTMLButtonElement>("button:has(.lucide-x)")!.click();
        await tick();
        flushSync();
        expect(activePreset.regex).toEqual([regex("second")]);
        expect(target.querySelector("textarea")).toBeNull();
        expect(Sortable.get(list)).toBeTruthy();
        click("second");
        expect(Sortable.get(list)).toBeFalsy();
        click("second");
        expect(Sortable.get(list)).toBeTruthy();
    },
);

it("keeps drag disabled while another open row survives a deletion", async () => {
    mountPreset([regex("first"), regex("second")]);
    const list = target.querySelector<HTMLElement>("[data-risu-idx]")!.parentElement!;
    click("second");
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    list.querySelector<HTMLButtonElement>("button:has(.lucide-x)")!.click();
    await tick();
    flushSync();
    expect(target.querySelector("textarea")!.value).toBe("second");
    expect(Sortable.get(list)).toBeFalsy();
    click("second");
    expect(Sortable.get(list)).toBeTruthy();
});

it.each([
    ["g", 0, "g<order -2>"],
    ["g<order NaN><cbs>", 0, "g<order -2><cbs>"],
    ["g<order 7,cbs><no_end_nl>", 7, "g<order -2,cbs><no_end_nl>"],
] as const)("keeps %s on an empty order and accepts a later integer", async (flag, order, expected) => {
    mountPreset([{ ...regex("rule"), ableFlag: true, flag }]);
    click("rule");
    click("FLAGS");
    const input = target.querySelector<HTMLInputElement>('input[type="number"]')!;
    const commit = async (value: string) => {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await tick();
        input.dispatchEvent(new Event("change", { bubbles: true }));
        await tick();
    };
    input.focus();
    expect(input.value).toBe(String(order));
    // The draft can pass through a valid number before being cleared.
    input.value = "1";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    await commit("");
    expect(activePreset.regex[0].flag).toBe(flag);
    expect(input.value).toBe(String(order));
    await commit("-2");
    expect(activePreset.regex[0].flag).toBe(expected);
});

function changeOutput() {
    const output = target.querySelector("textarea")!;
    output.value = "replacement";
    output.dispatchEvent(new Event("input", { bubbles: true }));
    output.dispatchEvent(new Event("change", { bubbles: true }));
    expect(activePreset.regex[0].out).toBe("replacement");
}

function changeMode(type: string) {
    changeSelect(target.querySelector("select")!, type);
    expect(activePreset.regex[0].type).toBe(type);
}

it("keeps mounted chat rows when renaming or editing a send-only regex", async () => {
    mountPreset([regex("rule")]);
    click("rule");
    const reload = get(ReloadGUIPointer);
    const name = target.querySelector<HTMLInputElement>('input[type="text"]')!;
    name.value = "renamed";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    name.dispatchEvent(new Event("change", { bubbles: true }));
    expect(activePreset.regex[0].comment).toBe("renamed");
    changeMode("editprocess");
    changeOutput();
    await tick();
    expect(get(ReloadGUIPointer) - reload).toBe(0);
});

it.each([
    ["editinput", "edittrans", 1],
    ["edittrans", "disabled", 2],
] as const)("refreshes translated rows on output edits and mode switches from %s to %s", (from, to, count) => {
    mountPreset([{ ...regex("rule"), type: from }]);
    click("rule");
    const reload = get(ReloadGUIPointer);
    changeOutput();
    changeMode(to);
    expect(get(ReloadGUIPointer) - reload).toBe(count);
});

it.each(["output", "enable", "disable"])(
    "refreshes a display regex %s edit only after the save settles",
    async (edit) => {
        mountPreset([{ ...regex("rule"), type: edit === "enable" ? "disabled" : "editdisplay" }]);
        click("rule");
        const reload = get(ReloadGUIPointer);
        const saved = deferred<Awaited<ReturnType<typeof sync.flushResources>>>();
        const flush = vi.spyOn(sync, "flushResources").mockReturnValueOnce(saved.promise);
        if (edit === "output") changeOutput();
        else changeMode(edit === "enable" ? "editdisplay" : "disabled");
        await tick();
        expect(get(ReloadGUIPointer)).toBe(reload);
        expect(flush).toHaveBeenCalledTimes(1);
        saved.resolve({ discarded: [], refused: [] });
        await tick();
        expect(get(ReloadGUIPointer)).toBe(reload + 1);
    },
);

it("keeps invalid stored rows removable without losing neighboring scripts", async () => {
    mountPreset([null, regex("middle"), { ...regex("broken"), flag: 42 }, regex("last")]);
    expect(target.textContent).toContain(language.invalidRegexScript);
    for (const index of [1, 1, 0]) {
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        target.querySelector<HTMLButtonElement>(`[data-risu-idx="${index}"] button:has(.lucide-x)`)!.click();
        await tick();
        flushSync();
    }
    expect(activePreset.regex).toEqual([regex("last")]);
});

it("cancels a pending invalid row removal when a replacement list has the same invalid entry", async () => {
    mountPreset([null, regex("original")]);
    const answer = deferred<boolean>();
    vi.mocked(alertConfirm).mockReturnValueOnce(answer.promise);
    target.querySelector<HTMLButtonElement>('[data-risu-idx="0"] button:has(.lucide-x)')!.click();
    activePreset.regex = [null, regex("new")];
    flushSync();
    answer.resolve(true);
    await tick();
    expect(activePreset.regex).toEqual([null, regex("new")]);
});

it.each([
    ["Move Top", "<move_top>", "Multi Line (m)", "m", "X", "Y\nab"],
    ["Move Bottom", "<move_bottom>", "Multi Line (m)", "m", "X", "ab\nY"],
    ["IN CBS Parsing", "<cbs>", "Dot All (s)", "s", "{{char}}", "aYb"],
])("keeps %s active when toggling a native flag off", (action, token, native, letter, pattern, expected) => {
    mountPreset([{ ...regex("rule"), in: pattern, out: "Y" }]);
    click("rule");
    target.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    flushSync();
    click("FLAGS");
    click(action);
    click(native);
    expect(activePreset.regex[0].flag).toBe(`g${token}${letter}`);
    click(native);
    expect.soft(activePreset.regex[0].flag).toBe(`g${token}`);

    const result = runRegexScripts("aXb", activePreset.regex, {
        mode: "editoutput",
        chatID: -1,
        parse: (text) => text.replace("{{char}}", "X"),
        repeatBackSource: () => "",
        applyEffect() {},
    });
    expect(result).toBe(expected);
});

it.each(["character switch", "row replacement"])(
    "cancels regex deletion after a %s during confirmation",
    async (change) => {
        install();
        selectCharacter("a");
        instance = mount(RegexList, {
            target,
            props: {
                get value() {
                    return selectedCharacter()!.customscript;
                },
                set value(next) {
                    selectedCharacter()!.customscript = next;
                },
                get popupEditorContext() {
                    return selectedCharacter()!.chaId;
                },
            },
        });
        flushSync();
        const answer = deferred<boolean>();
        vi.mocked(alertConfirm).mockReturnValueOnce(answer.promise);
        target.querySelector<HTMLButtonElement>('[data-risu-idx="0"] button:has(.lucide-x)')!.click();
        expect(alertConfirm).toHaveBeenCalled();
        if (change === "character switch") selectCharacter("b");
        else selectedCharacter()!.customscript = [regex("remote replacement")];
        flushSync();
        const before = JSON.parse(JSON.stringify(characterList().map((owner) => owner.customscript)));
        answer.resolve(true);
        await tick();
        flushSync();
        expect(characterList().map((owner) => owner.customscript)).toEqual(before);
    },
);

it.each(["preset switch", "list replacement"])(
    "cancels a preset regex import after a %s while picking the file",
    async (change) => {
        mountPreset();
        const picked = deferred<Awaited<ReturnType<typeof io.selectSingleFile>>>();
        io.selectSingleFile.mockReturnValueOnce(picked.promise);
        target.querySelector<HTMLButtonElement>("button:has(.lucide-hard-drive-upload)")!.click();
        expect(io.selectSingleFile).toHaveBeenCalledExactlyOnceWith(["json"]);
        if (change === "preset switch") selectPreset("p2");
        else activePreset.regex = [regex("remote")];
        flushSync();
        picked.resolve({
            name: "scripts.json",
            data: new TextEncoder().encode(JSON.stringify({ type: "regex", data: [regex("imported")] })),
        });
        await tick();
        await tick();
        flushSync();
        expect(settings.presets.map((preset) => preset.regex)).toEqual([
            [regex(change === "preset switch" ? "p1" : "remote")],
            [regex("p2")],
        ]);
    },
);

it("treats cancelling regex import as a no-op without writing or replacing the list", async () => {
    const setValueSpy = mountPreset();
    const initialRef = activePreset.regex;
    const picked = deferred<Awaited<ReturnType<typeof io.selectSingleFile>>>();
    io.selectSingleFile.mockReturnValueOnce(picked.promise);
    target.querySelector<HTMLButtonElement>("button:has(.lucide-hard-drive-upload)")!.click();
    expect(io.selectSingleFile).toHaveBeenCalledExactlyOnceWith(["json"]);

    picked.resolve(null);
    await tick();
    await tick();
    flushSync();

    expect(setValueSpy).not.toHaveBeenCalled();
    expect(activePreset.regex).toBe(initialRef);
    expect(activePreset.regex).toEqual([regex("p1")]);
});

describe("sorting again after a drop", () => {
    const list = () => target.querySelector<HTMLElement>("[data-risu-idx]")!.parentElement!;
    /** Drops the first row at the end, as SortableJS reports it. */
    function dropFirstLast() {
        const sortable = Sortable.get(list())!;
        list().append(list().querySelector("[data-risu-idx]")!);
        const dropped = sortable.options.onEnd!.call(
            sortable,
            {} as Sortable.SortableEvent,
        ) as unknown as Promise<void>;
        flushSync();
        return dropped;
    }

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        mountPreset([regex("first"), regex("second")]);
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("waits for a row opened right after the drop to close", async () => {
        await Promise.all([dropFirstLast(), vi.advanceTimersByTimeAsync(1)]);
        expect(activePreset.regex).toEqual([regex("second"), regex("first")]);
        expect(Sortable.get(list())).toBeTruthy();

        const dropped = dropFirstLast();
        click("first");
        await Promise.all([dropped, vi.advanceTimersByTimeAsync(1)]);
        expect(activePreset.regex).toEqual([regex("first"), regex("second")]);
        expect(target.querySelector("textarea")!.value).toBe("first");
        expect(Sortable.get(list())).toBeFalsy();
        click("first");
        expect(Sortable.get(list())).toBeTruthy();
    });

    it("stops when the list was unmounted right after the drop", async () => {
        const dropped = dropFirstLast();
        await unmount(instance!);
        instance = undefined;
        const create = vi.spyOn(Sortable, "create");
        await Promise.all([dropped, vi.advanceTimersByTimeAsync(1)]);
        expect(create).not.toHaveBeenCalled();
    });
});
