// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from "vitest";

// `settings.ui.customBackground` syncs to every device and names the image to draw, so it must hold only
// a saved image key or "". The picker and the image store are held open to look at it in between.

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { alertError } from "src/ts/alert";
import * as database from "src/ts/storage/database.svelte";
import { setRecordWriteListener } from "src/ts/storage/records.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import * as util from "src/ts/util";
import CustomBackgroundToggle from "./CustomBackgroundToggle.svelte";

type Picked = Awaited<ReturnType<typeof util.selectSingleFile>>;
const image: Picked = { name: "sky.png", data: Uint8Array.of(1) };

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

let target: HTMLElement;
let instance: ReturnType<typeof mount> | null = null;
let picking: ReturnType<typeof deferred<Picked>>;
let saving: ReturnType<typeof deferred<string>>;
let save: MockInstance<typeof database.saveImage>;
/** Each value the record held after a local write. */
let written: string[];

const box = () => target.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const state = () => ({ checked: box().checked, stored: settings.ui.customBackground });

/** Runs every promise continuation that is ready; nothing here waits on a timer. */
async function settle() {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
}

function toggle() {
    box().click();
    flushSync();
}

async function leavePage() {
    await unmount(instance!);
    instance = null;
}

function open(customBackground: string) {
    installFlatDatabase({ characters: [], customBackground });
    written = [];
    setRecordWriteListener((kind) => {
        if (kind === "ui") written.push(settings.ui.customBackground);
    });
    instance = mount(CustomBackgroundToggle, { target });
    flushSync();
}

async function startUpload() {
    toggle();
    picking.resolve(image);
    await settle();
    expect(save).toHaveBeenCalledExactlyOnceWith(image!.data);
}

beforeEach(() => {
    vi.mocked(alertError).mockClear();
    picking = deferred<Picked>();
    saving = deferred<string>();
    vi.spyOn(util, "selectSingleFile").mockReturnValueOnce(picking.promise);
    save = vi.spyOn(database, "saveImage").mockReturnValueOnce(saving.promise);
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    if (instance) await leavePage();
    setRecordWriteListener(null);
    target.remove();
    vi.restoreAllMocks();
});

it("shows the box checked during the pick and the upload, and stores only the saved image key", async () => {
    open("");
    expect(state()).toEqual({ checked: false, stored: "" });
    toggle();
    expect(state()).toEqual({ checked: true, stored: "" });
    picking.resolve(image);
    await settle();
    expect(save).toHaveBeenCalledExactlyOnceWith(image!.data);
    expect(state()).toEqual({ checked: true, stored: "" });

    saving.resolve("assets/sky.png");
    await settle();
    expect(state()).toEqual({ checked: true, stored: "assets/sky.png" });
    expect(written).toEqual(["assets/sky.png"]);
});

it("clears a saved background when the user turns the toggle off", () => {
    open("assets/sky.png");
    expect(state()).toEqual({ checked: true, stored: "assets/sky.png" });
    toggle();
    expect(state()).toEqual({ checked: false, stored: "" });
});

it("stays off when the picker is cancelled", async () => {
    open("");
    toggle();
    picking.resolve(null);
    await settle();
    expect(state()).toEqual({ checked: false, stored: "" });
    expect(written).toEqual([]);
    expect(save).not.toHaveBeenCalled();
    expect(alertError).not.toHaveBeenCalled();
});

it.each(["file read", "upload"])("shows a failed %s and stays off", async (step) => {
    const failure = new Error("Unavailable");
    open("");
    if (step === "upload") {
        await startUpload();
        saving.reject(failure);
    } else {
        toggle();
        picking.reject(failure);
    }
    await settle();
    expect(alertError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(state()).toEqual({ checked: false, stored: "" });
    expect(written).toEqual([]);
});

it.each([
    { exit: "turning the toggle off", outcome: "completes" },
    { exit: "turning the toggle off", outcome: "fails" },
    { exit: "leaving the page", outcome: "completes" },
    { exit: "leaving the page", outcome: "fails" },
])("ignores an upload that $outcome after $exit", async ({ exit, outcome }) => {
    open("");
    await startUpload();
    if (exit === "leaving the page") {
        await leavePage();
    } else {
        toggle();
        expect(state()).toEqual({ checked: false, stored: "" });
    }

    if (outcome === "completes") saving.resolve("assets/late.png");
    else saving.reject(new Error("Unavailable"));
    await settle();
    expect(settings.ui.customBackground).toBe("");
    expect(written.filter((value) => value !== "")).toEqual([]);
    expect(alertError).not.toHaveBeenCalled();
    if (instance) expect(box().checked).toBe(false);
});
