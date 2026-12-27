// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { alertConfirm } from "src/ts/alert";
import { language } from "src/lang";
import { characterList, selectedCharacter } from "src/ts/storage/characterStore.svelte";
import type { ClientCharacter } from "src/ts/storage/characterStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import TriggerList from "./TriggerList.svelte";

let instance: ReturnType<typeof mount>;
let target: HTMLDivElement;
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}
const owner = () => selectedCharacter() as ClientCharacter;
const scripts = (): ClientCharacter["triggerscript"][] =>
    JSON.parse(JSON.stringify(characterList().map((entry) => (entry as ClientCharacter).triggerscript)));
const button = (text: string) =>
    [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === text)!;

beforeEach(() => {
    vi.useFakeTimers();
    installFlatDatabaseWithChats({
        characters: ["a", "b"].map((chaId) => ({
            chaId,
            type: "character",
            name: chaId,
            chats: [{ id: `${chaId}-chat`, name: chaId, message: [], localLore: [], note: "" }],
            triggerscript: [
                {
                    comment: `${chaId} script`,
                    type: "start",
                    conditions: [],
                    effect: [{ type: "triggercode", code: `${chaId} code` }],
                },
            ],
        })),
    });
    selectCharacter("a");
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(TriggerList, {
        target,
        props: {
            get value() {
                return owner().triggerscript;
            },
            set value(next) {
                owner().triggerscript = next;
            },
            get popupEditorContext() {
                return selectedCharacter()!.chaId;
            },
            lowLevelAble: true,
        },
    });
    flushSync();
});
afterEach(async () => {
    await unmount(instance);
    target.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

const changes = ["character switch", "list replacement"] as const;
function changeTarget(change: (typeof changes)[number], expected: ReturnType<typeof scripts>) {
    if (change === "character switch") {
        selectCharacter("b");
    } else {
        const extra = { comment: "new event", type: "manual" as const, conditions: [], effect: [] };
        owner().triggerscript = [...owner().triggerscript, extra];
        expected[0].push(extra);
    }
    flushSync();
}

describe.each([
    ["Lua", { type: "triggerlua", code: "" }],
    ["V2", { type: "v2Header", code: "", indent: 0 }],
] as const)("%s mode changes", (mode, header) => {
    it.each(changes)("cancels after a %s during confirmation", async (change) => {
        const expected = scripts();
        const answer = deferred<boolean>();
        vi.mocked(alertConfirm).mockReturnValueOnce(answer.promise);
        button(mode).click();
        expect(alertConfirm).toHaveBeenLastCalledWith(language.triggerSwitchWarn);
        changeTarget(change, expected);
        answer.resolve(true);
        await tick();
        flushSync();
        expect(scripts()).toEqual(expected);
    });

    it("installs the confirmed mode header on the original list", async () => {
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        button(mode).click();
        await tick();
        flushSync();
        expect(owner().triggerscript[0].effect[0]).toEqual(header);
    });
});

it.each(changes)("cancels a V2 import after a %s while reading the file", async (change) => {
    expect(button(language.edit)).toBeUndefined();
    owner().triggerscript = [
        { comment: "", type: "manual", conditions: [], effect: [{ type: "v2Header", code: "", indent: 0 }] },
        { comment: "a event", type: "manual", conditions: [], effect: [] },
    ];
    flushSync();
    // The lazy editor can already be cached from another mount.
    await vi.dynamicImportSettled();
    flushSync();
    button(language.edit).click();
    flushSync();
    const expected = scripts();
    let picker: HTMLInputElement | undefined;
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
        expect(this.type).toBe("file");
        picker = this;
    });
    document.querySelector<HTMLButtonElement>("button:has(.lucide-upload)")!.click();
    expect(picker).toBeDefined();
    const read = deferred<string>();
    const text = vi.fn(() => read.promise);
    Object.defineProperty(picker!, "files", { value: [{ name: "triggers.json", text }] });
    picker!.dispatchEvent(new Event("change"));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await tick();
    expect(text).toHaveBeenCalledOnce();
    changeTarget(change, expected);
    read.resolve(JSON.stringify([{ comment: "imported for a", type: "manual", conditions: [], effect: [] }]));
    await tick();
    flushSync();
    expect(scripts()).toEqual(expected);
});
