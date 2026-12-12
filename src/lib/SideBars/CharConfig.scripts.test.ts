// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({
    selectSingleFile: vi.fn<typeof import("src/ts/util").selectSingleFile>(),
}));

vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({
        holdFileSrc: () => ({ src: Promise.resolve(""), release: () => {} }),
        getFileSrc: vi.fn(async () => ""),
    }),
);
vi.mock("src/ts/characters", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/characters")>()),
    getCharImage: vi.fn(async () => ""),
}));
vi.mock("src/ts/tokenizer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/tokenizer")>()),
    countTokens: vi.fn(async () => 0),
}));
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/util", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/util")>()),
    selectSingleFile: io.selectSingleFile,
}));
vi.mock("src/lib/SideBars/LoreBook/LoreBookSetting.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Scripts/RegexList.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Scripts/TriggerList.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Toggles.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/UI/GUI/TextAreaInput.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/UI/GUI/MultiLangInput.svelte", () => ({ default: () => {} }));

import { normalizeCharacter } from "../../../shared/characters.ts";
import CharConfig from "./CharConfig.svelte";
import { language } from "src/lang";
import { alertError, alertNormal } from "src/ts/alert";
import { CharConfigSubMenu } from "src/ts/stores.svelte";
import { characterSnapshot, findCharacter } from "src/ts/storage/characterStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { applyRawCharacter, setCharacterWriteListener } from "src/ts/storage/records.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";

let target: HTMLDivElement | null = null;
let instance: ReturnType<typeof mount> | null = null;

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}

const regex = (name: string) => ({ comment: name, in: name, out: name, type: "editoutput" as const });

function setupCharacter(chaId = "c1") {
    installFlatDatabaseWithChats({
        modules: [{ id: "existing", name: "Existing", description: "" }],
        characters: [
            normalizeCharacter({
                chaId,
                type: "character",
                name: "Alice",
                customscript: [regex("initial")],
                chats: [{ id: "k1", name: "K", note: "", localLore: [], message: [] }],
            }),
            {
                chaId: "c2",
                type: "character",
                name: "Bob",
                customscript: [regex("other")],
                chats: [{ id: "k2", name: "K2", note: "", localLore: [], message: [] }],
            },
        ],
    });
    selectCharacter(chaId);
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(CharConfig, { target });
    flushSync();
    CharConfigSubMenu.set(4);
    flushSync();
}

afterEach(async () => {
    setCharacterWriteListener(null);
    io.selectSingleFile.mockReset();
    if (instance) await unmount(instance);
    instance = null;
    target?.remove();
    target = null;
});

it("rejects a malformed regex file without writing any scripts to the character", async () => {
    setupCharacter();
    const writes = vi.fn();
    setCharacterWriteListener({ character: writes, membership: vi.fn() });
    io.selectSingleFile.mockResolvedValueOnce({
        name: "scripts.json",
        data: new TextEncoder().encode(JSON.stringify({ type: "regex", data: [regex("prefix"), null] })),
    });
    target!.querySelector<HTMLButtonElement>("button:has(.lucide-hard-drive-upload)")!.click();
    await tick();
    await tick();
    flushSync();
    expect(alertError).toHaveBeenCalledWith(language.errors.noData);
    expect(writes).not.toHaveBeenCalled();
    expect(findCharacter("c1")?.customscript).toEqual([regex("initial")]);
});

it("treats cancelling regex import as a no-op even when a concurrent update lands while the picker is open", async () => {
    setupCharacter("c1");
    const picked = deferred<Awaited<ReturnType<typeof io.selectSingleFile>>>();
    io.selectSingleFile.mockReturnValueOnce(picked.promise);

    const writes = vi.fn();
    setCharacterWriteListener({ character: writes, membership: vi.fn() });

    target!.querySelector<HTMLButtonElement>("button:has(.lucide-hard-drive-upload)")!.click();
    expect(io.selectSingleFile).toHaveBeenCalledExactlyOnceWith(["json"]);

    const remote = { ...(characterSnapshot("c1") as Record<string, unknown>), customscript: [regex("remote-edit")] };
    applyRawCharacter("c1", remote);
    flushSync();

    picked.resolve(null);
    await tick();
    await tick();
    flushSync();

    expect(writes).not.toHaveBeenCalled();
    expect(findCharacter("c1")?.customscript).toEqual([regex("remote-edit")]);
});

it("appends imported regex scripts to the freshly resolved character when a concurrent update lands during import", async () => {
    setupCharacter("c1");
    const picked = deferred<Awaited<ReturnType<typeof io.selectSingleFile>>>();
    io.selectSingleFile.mockReturnValueOnce(picked.promise);

    target!.querySelector<HTMLButtonElement>("button:has(.lucide-hard-drive-upload)")!.click();
    expect(io.selectSingleFile).toHaveBeenCalledExactlyOnceWith(["json"]);

    const remote = { ...(characterSnapshot("c1") as Record<string, unknown>), customscript: [regex("remote-added")] };
    applyRawCharacter("c1", remote);
    selectCharacter("c2");
    flushSync();

    picked.resolve({
        name: "scripts.json",
        data: new TextEncoder().encode(JSON.stringify({ type: "regex", data: [regex("imported")] })),
    });
    await tick();
    await tick();
    flushSync();

    expect(findCharacter("c1")?.customscript).toEqual([regex("remote-added"), regex("imported")]);
    expect(findCharacter("c2")?.customscript).toEqual([regex("other")]);
});

it("aborts regex import cleanly when the character is trashed or removed while the picker is open", async () => {
    setupCharacter("c1");
    const pickedTrashed = deferred<Awaited<ReturnType<typeof io.selectSingleFile>>>();
    io.selectSingleFile.mockReturnValueOnce(pickedTrashed.promise);

    const writes = vi.fn();
    setCharacterWriteListener({ character: writes, membership: vi.fn() });

    target!.querySelector<HTMLButtonElement>("button:has(.lucide-hard-drive-upload)")!.click();

    const trashed = { ...(characterSnapshot("c1") as Record<string, unknown>), trashTime: Date.now() };
    applyRawCharacter("c1", trashed);
    flushSync();

    pickedTrashed.resolve({
        name: "scripts.json",
        data: new TextEncoder().encode(JSON.stringify({ type: "regex", data: [regex("imported")] })),
    });
    await tick();
    await tick();
    flushSync();

    expect(writes).not.toHaveBeenCalled();
    expect(findCharacter("c1")?.customscript).toEqual([regex("initial")]);

    // Also verify removal while picker is open.
    selectCharacter("c2");
    flushSync();
    const pickedRemoved = deferred<Awaited<ReturnType<typeof io.selectSingleFile>>>();
    io.selectSingleFile.mockReturnValueOnce(pickedRemoved.promise);

    target!.querySelector<HTMLButtonElement>("button:has(.lucide-hard-drive-upload)")!.click();
    applyRawCharacter("c2", null);
    flushSync();

    pickedRemoved.resolve({
        name: "scripts.json",
        data: new TextEncoder().encode(JSON.stringify({ type: "regex", data: [regex("imported")] })),
    });
    await tick();
    await tick();
    flushSync();

    expect(writes).not.toHaveBeenCalled();
    expect(findCharacter("c2")).toBeUndefined();
});

it.each(["customscript", "triggerscript"])(
    "refuses a malformed %s on module conversion and still allows a later valid conversion",
    async (field) => {
        setupCharacter();
        CharConfigSubMenu.set(2);
        flushSync();
        const original = characterSnapshot("c1") as Record<string, unknown>;
        const convert = async () => {
            flushSync();
            const button = Array.from(target!.querySelectorAll("button")).find(
                (node) => node.textContent?.trim() === language.convertToModule,
            );
            button!.click();
            await tick();
        };
        applyRawCharacter("c1", { ...original, [field]: "not a list" });
        await convert();
        expect(settings.modules.map((m) => m.id)).toEqual(["existing"]);
        expect(alertError).toHaveBeenCalledOnce();
        expect(alertNormal).not.toHaveBeenCalled();
        applyRawCharacter("c1", original);
        await convert();
        expect(settings.modules).toHaveLength(2);
        expect(settings.modules[1]).toMatchObject({ name: "Alice", regex: [regex("initial")] });
        expect(alertNormal).toHaveBeenCalledWith(language.successfullyConverted);
    },
);
