// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ selectSingleFile: vi.fn<typeof import("src/ts/util").selectSingleFile>() }));
vi.mock("src/ts/util", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/util")>()),
    selectSingleFile: io.selectSingleFile,
}));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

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
    });
    expect(result.data).toBe(expected);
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

it("cancels a preset regex import after a preset switch without mutating either list", async () => {
    mountPreset();
    const picked = deferred<Awaited<ReturnType<typeof io.selectSingleFile>>>();
    io.selectSingleFile.mockReturnValueOnce(picked.promise);
    target.querySelector<HTMLButtonElement>("button:has(.lucide-hard-drive-upload)")!.click();
    expect(io.selectSingleFile).toHaveBeenCalledExactlyOnceWith(["json"]);
    const before = JSON.parse(JSON.stringify(settings.presets.map((preset) => preset.regex)));
    selectPreset("p2");
    flushSync();
    picked.resolve({
        name: "scripts.json",
        data: new TextEncoder().encode(JSON.stringify({ type: "regex", data: [regex("imported")] })),
    });
    await tick();
    await tick();
    flushSync();
    expect(settings.presets.map((preset) => preset.regex)).toEqual(before);
});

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
