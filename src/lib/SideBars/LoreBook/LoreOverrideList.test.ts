// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Chat, ChatLoreOverride, loreBook } from "../../../../shared/database.ts";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/process/serverCommands", async () =>
    (await import("src/ts/process/tests/serverCommandsMock")).createServerCommandsMock(),
);
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: vi.fn(async (path, init) => {
            if (path !== "/api/tokens/count") throw new Error(`Unexpected request: ${path}`);
            const { texts } = JSON.parse(String(init?.body)) as { texts: string[] };
            return Response.json({ counts: texts.map(() => 0) });
        }),
    }),
);
const readRefs = vi.hoisted(() =>
    vi.fn(async (_refs: { id: string }[] = []) => ({ epoch: "", items: [] as unknown[] })),
);
vi.mock("src/ts/storage/resourceClient", async () =>
    (await import("src/ts/storage/tests/resourceClientMock")).createResourceClientMock({ readRefs }),
);

import { RESOURCE_KIND } from "../../../../shared/resources.ts";
import { language } from "src/lang";
import { alertConfirm, alertError } from "src/ts/alert";
import { chatStatusKey } from "src/ts/process/chatStatus.svelte";
import { loadLoreBookV3Prompt } from "src/ts/process/lorebook.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { followedJobs } from "src/ts/process/serverCommands";
import { selectedCharacter } from "src/ts/storage/characterStore.svelte";
import * as versions from "src/ts/storage/characterVersions.svelte";
import { noteRemoteCharacterVersion, resetCharacterVersions } from "src/ts/storage/characterVersions.svelte";
import {
    acceptRemoteChat,
    assembleChats,
    findChat,
    forgetCharacter,
    hasChatPin,
    seedChats,
    selectChat,
    setChatMeta,
    setChatWorkListener,
    takeChatWork,
} from "src/ts/storage/chatStore.svelte";
import { setCharacterWriteListener } from "src/ts/storage/records.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { chatWindowFixture } from "src/ts/storage/tests/chatWindowFixture";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import LoreBookSetting from "./LoreBookSetting.svelte";
import LoreOverrideList from "./LoreOverrideList.svelte";

const strings = language.chatLoreOverrides;
const ref = { chaId: "owner", chatId: "chat" };
const other = { chaId: "owner", chatId: "other" };
const entry = (comment: string, extra: Partial<loreBook> = {}): loreBook => ({
    comment,
    key: comment,
    content: `${comment} prompt`,
    secondkey: "",
    insertorder: 100,
    mode: "normal",
    alwaysActive: false,
    selective: false,
    ...extra,
});
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const stored = () => findChat(ref)!;
const originals = () => selectedCharacter()!.globalLore;
const chatWrites = vi.fn();
const characterWrites = vi.fn();
let target: HTMLDivElement;
let instance: ReturnType<typeof mount> | undefined;
const releases: (() => void)[] = [];

function install({
    globalLore,
    overrides,
    localLore = [],
}: {
    globalLore: loreBook[];
    overrides?: ChatLoreOverride[];
    localLore?: loreBook[];
}) {
    installFlatDatabaseWithChats({
        localActivationInGlobalLorebook: true,
        loreBookDepth: 6,
        loreBookToken: 800,
        characters: [
            {
                chaId: ref.chaId,
                name: "Owner",
                type: "character",
                globalLore,
                chats: [ref, other].map(({ chatId }) => ({
                    id: chatId,
                    name: chatId,
                    note: "",
                    message: [],
                    localLore: copy(localLore),
                    ...(overrides === undefined ? {} : { loreOverrides: copy(overrides) }),
                })),
            },
            {
                chaId: "member",
                name: "Member",
                type: "character",
                globalLore: [entry("Member lore", { id: "member-lore" })],
                chats: [{ id: "member-chat", name: "member-chat", note: "", message: [], localLore: [] }],
            },
        ],
    });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, ref.chatId);
    flushSync();
    chatWrites.mockClear();
    characterWrites.mockClear();
    setChatWorkListener(chatWrites);
    setCharacterWriteListener({ character: characterWrites, membership: characterWrites });
}

function button(name: string, root: ParentNode = target) {
    const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
        (element) => element.textContent?.trim() === name,
    );
    expect(found, `button ${name}`).toBeDefined();
    return found!;
}
function row(name: string) {
    return button(name).parentElement!.parentElement!;
}
/** The row's state control, found by the accessible name that includes the row's own name. */
function group(name: string, root: ParentNode = target) {
    const label = strings.stateFor(name);
    const found = [...root.querySelectorAll<HTMLElement>('[role="group"]')].find(
        (element) => element.getAttribute("aria-label") === label,
    );
    expect(found, `state control ${name}`).toBeDefined();
    return found!;
}
/** The pressed segment's label; exactly one segment is pressed, and it is the highlighted one. */
function pressed(name: string, root: ParentNode = target) {
    const buttons = [...group(name, root).querySelectorAll<HTMLButtonElement>("[data-segment-btn]")];
    const on = buttons.filter((element) => element.getAttribute("aria-pressed") === "true");
    expect(
        on.map((element) => element.textContent?.trim()),
        `pressed segments of ${name}`,
    ).toHaveLength(1);
    expect(buttons.filter((element) => element.classList.contains("segmented-btn-active"))).toEqual(on);
    return on[0].textContent!.trim();
}
const setState = (name: string, label: string, root: ParentNode = target) => click(button(label, group(name, root)));
/** The folder indicator's text, or null while hidden: the one element the control describes itself with, in the row's header. */
function indicator(name: string) {
    const described = group(name).getAttribute("aria-describedby");
    const header = row(name).firstElementChild!;
    if (described === null) {
        expect(header.textContent).not.toMatch(/\d+ changed/);
        return null;
    }
    const elements = document.querySelectorAll(`[id="${described}"]`);
    expect(elements, `indicator ${described}`).toHaveLength(1);
    expect(header.contains(elements[0])).toBe(true);
    return elements[0].textContent!.trim();
}
/** The row's own notices (not its members'). */
const notices = (name: string) =>
    [...row(name).children].filter((element) => element.tagName === "P").map((element) => element.textContent!.trim());
const dimmed = (name: string) => button(name).classList.contains("text-textcolor2");
const releaseAllButtons = () =>
    [...target.querySelectorAll<HTMLButtonElement>("button")].filter(
        (element) => element.textContent?.trim() === strings.releaseAll,
    );
const turnOffAllButtons = () =>
    [...target.querySelectorAll<HTMLButtonElement>("button")].filter(
        (element) => element.textContent?.trim() === strings.turnOffAll,
    );
function click(element: HTMLElement) {
    element.click();
    flushSync();
}
function edit(control: HTMLInputElement | HTMLTextAreaElement, value: string) {
    control.value = value;
    control.dispatchEvent(new Event("input", { bubbles: true }));
    control.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
}
// The dialog and chat window continuations run with a controlled clock; no real sleep.
async function settle() {
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    flushSync();
}
function checkbox(name: string, root: ParentNode = target) {
    return [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((box) => box.alt === name);
}
async function previewPrompts() {
    const pending = loadLoreBookV3Prompt(ref);
    await settle();
    return (await pending).actives.map((active) => active.prompt).sort();
}
function render(settings = false) {
    instance = settings ? mount(LoreBookSetting, { target }) : mount(LoreOverrideList, { target });
    flushSync();
    if (settings) click(button(language.Chat));
}
function holdConfirmation() {
    let answer!: (confirmed: boolean) => void;
    vi.mocked(alertConfirm).mockReturnValueOnce(
        new Promise<boolean>((resolve) => {
            answer = resolve;
        }),
    );
    return answer;
}
/** A server copy of the chat with these overrides replaces the held one (another client wrote it). */
function remoteOverrides(loreOverrides: ChatLoreOverride[]) {
    const data = { ...copy(stored()), loreOverrides } as Chat;
    acceptRemoteChat({ characterId: ref.chaId, id: ref.chatId, revision: "r2", data });
    flushSync();
}

it("keeps activation fields editable on cards with the legacy lorePlus flag", () => {
    install({ globalLore: [entry("Dragon", { key: "fire", selective: true, secondkey: "cave" })] });
    selectedCharacter()!.lorePlus = true;
    render(true);
    click(button(language.character));
    click(button("Dragon"));
    const inputs = [...target.querySelectorAll<HTMLInputElement>("input")];
    expect(inputs.map((input) => input.value)).toEqual(expect.arrayContaining(["fire", "cave", "100"]));
    expect(inputs.map((input) => input.alt)).toEqual(
        expect.arrayContaining([language.selective, language.useRegexLorebook]),
    );
    edit(
        inputs.find((input) => input.value === "fire")!,
        "smoke",
    );
    expect(originals()[0].key).toBe("smoke");

    settings.ui.useExperimental = true;
    click(button(language.settings));
    expect(target.textContent).not.toContain("LoreBook+");
    expect(selectedCharacter()!.lorePlus).toBe(true);
});

it("retains recursive matches when switching from global to character lore settings", async () => {
    const castle = entry("Castle", { alwaysActive: true, content: "A dragon lives here." });
    const dragon = entry("Dragon", { key: "dragon" });
    install({ globalLore: [castle, dragon] });
    render(true);
    click(button(language.settings));
    const both = [castle.content, dragon.content];
    expect(await previewPrompts()).toEqual(both);

    click(checkbox(language.useGlobalSettings)!);
    expect(await previewPrompts()).toEqual(both);
    expect(selectedCharacter()!.loreSettings).toMatchObject({
        scanDepth: 6,
        tokenBudget: 800,
        recursiveScanning: true,
    });
    expect(checkbox(language.recursiveScanning)!.checked).toBe(true);

    click(checkbox(language.recursiveScanning)!);
    expect(await previewPrompts()).toEqual([castle.content]);
});

it("renders the character lore token budget above 4096 without an upper limit", () => {
    install({ globalLore: [] });
    selectedCharacter()!.loreSettings = { tokenBudget: 8000, scanDepth: 4, recursiveScanning: false };
    render(true);
    click(button(language.settings));
    const caption = [...target.querySelectorAll("span")].find((node) => node.textContent === language.loreBookToken)!;
    const input = caption.nextElementSibling as HTMLInputElement;
    expect(input.type).toBe("number");
    expect(input.value).toBe("8000");
    expect(input.min).toBe("0");
    expect(input.hasAttribute("max")).toBe(false);

    edit(input, "9000");
    expect(selectedCharacter()!.loreSettings.tokenBudget).toBe(9000);
    expect(input.value).toBe("9000");
});

beforeEach(() => {
    vi.useFakeTimers();
    resetCharacterVersions();
    readRefs.mockReset();
    readRefs.mockImplementation(async () => ({ epoch: "", items: [] }));
    vi.mocked(alertConfirm).mockReset().mockResolvedValue(true);
    vi.mocked(alertError).mockClear();
    followedJobs.set(new Map());
    target = document.createElement("div");
    document.body.append(target);
});
afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    setChatWorkListener(null);
    setCharacterWriteListener(null);
    followedJobs.set(new Map());
    for (const release of releases.splice(0)) release();
    flushSync();
    selectCharacter(null);
    flushSync();
    resetCharacterVersions();
    target.remove();
    vi.clearAllTimers();
    vi.useRealTimers();
});

function withOwnerReadCount(run: (reads: () => number) => void) {
    let reads = 0;
    const globalLore = new Proxy(originals(), {
        get(list, key, receiver) {
            if (typeof key === "string" && /^\d+$/.test(key)) reads++;
            return Reflect.get(list, key, receiver);
        },
    });
    const state = vi.spyOn(versions, "effectiveCharacterState").mockReturnValue({
        state: "head",
        character: { ...selectedCharacter()!, globalLore },
    });
    try {
        run(() => reads);
    } finally {
        state.mockRestore();
    }
}

it("bounds owner lore reads across visible overrides and a closed folder when pinning an entry", () => {
    const books = Array.from({ length: 40 }, (_, i) =>
        entry(`Entry ${i}`, { id: String(i), folder: i < 20 ? "f" : undefined }),
    );
    install({
        globalLore: [entry("Folder", { mode: "folder", key: "f", id: "f" }), ...books],
        overrides: books.slice(0, 30).map((book) => ({ entry: book, off: false })),
    });
    withOwnerReadCount((reads) => {
        render();
        const mounted = reads();
        expect(indicator("Folder")).toBe(strings.changed(20));
        setState("Entry 39", strings.off);
        expect(pressed("Entry 39")).toBe(strings.off);
        expect(indicator("Folder")).toBe(strings.changed(20));
        const bound = originals().length * 16;
        expect(mounted).toBeGreaterThanOrEqual(originals().length);
        expect(mounted).toBeLessThan(bound);
        expect(reads() - mounted).toBeLessThan(bound);
    });
});

it.each([40, 80, 160])("bounds owner lore reads when turning off %i entries without ids", (count) => {
    const books = Array.from({ length: count }, (_, i) => entry(`Entry ${i}`, { folder: "f" }));
    install({ globalLore: [entry("Folder", { mode: "folder", key: "f" }), ...books] });
    withOwnerReadCount((reads) => {
        render();
        click(button("Folder"));
        const before = reads();
        click(turnOffAllButtons()[0]);
        const delta = reads() - before;
        const members = originals().slice(1);
        expect(new Set(members.map((book) => book.id).filter(Boolean)).size).toBe(count);
        expect(stored().loreOverrides).toEqual(members.map((entry) => ({ entry, off: true })));
        expect(chatWrites).toHaveBeenCalledOnce();
        expect(delta).toBeGreaterThanOrEqual(count);
        expect(delta).toBeLessThan(originals().length * 24);
    });
});

it.each(["missing", "duplicate"] as const)(
    "Override pins an independent full copy of character lore with a %s id; Off keeps its edits",
    (idState) => {
        const source = entry("Dragon", {
            ...(idState === "duplicate" ? { id: "shared-id" } : {}),
            mode: "multiple",
            secondkey: "cave",
            selective: true,
            activationPercent: 37,
            insertorder: 412,
            bookVersion: 2,
            useRegex: false,
            extentions: { risu_case_sensitive: true },
            loreCache: { key: "cached", data: ["nested value"] },
        });
        const sibling = entry("Sibling", { id: "shared-id" });
        install({ globalLore: [source, sibling] });
        render();
        expect(target.textContent).not.toContain("Member lore");
        expect(target.textContent).toContain(strings.hint);
        expect(pressed("Dragon")).toBe(strings.original);
        setState("Dragon", strings.overridden);

        const id = originals()[0].id;
        expect(id).toEqual(expect.any(String));
        expect(id).toBeTruthy();
        expect(id).not.toBe("shared-id");
        expect(originals()).toEqual([{ ...source, id }, sibling]);
        expect(stored().loreOverrides).toEqual([{ entry: { ...source, id }, off: false }]);
        expect(stored().localLore).toEqual([]);
        expect(findChat(other)!.loreOverrides).toBeUndefined();
        expect(characterWrites).toHaveBeenCalledTimes(1);
        expect(pressed("Dragon")).toBe(strings.overridden);
        expect(pressed("Sibling")).toBe(strings.original);

        click(button("Dragon"));
        edit(row("Dragon").querySelector("textarea")!, "Only this chat's prompt");
        expect(stored().loreOverrides![0].entry).toEqual({ ...source, id, content: "Only this chat's prompt" });
        expect(originals()[0]).toEqual({ ...source, id });
        expect(characterWrites).toHaveBeenCalledTimes(1);

        // Off keeps the copy and its edits; the body stays editable.
        setState("Dragon", strings.off);
        expect(stored().loreOverrides).toEqual([
            { entry: { ...source, id, content: "Only this chat's prompt" }, off: true },
        ]);
        expect(pressed("Dragon")).toBe(strings.off);
        const prompt = row("Dragon").querySelector("textarea")!;
        expect(prompt.readOnly).toBe(false);
        edit(prompt, "Edited while off");
        expect(stored().loreOverrides![0]).toEqual({
            entry: { ...source, id, content: "Edited while off" },
            off: true,
        });
        setState("Dragon", strings.overridden);
        expect(stored().loreOverrides).toEqual([{ entry: { ...source, id, content: "Edited while off" }, off: false }]);
        expect(alertConfirm).not.toHaveBeenCalled();

        originals()[0].content = "Changed original";
        originals()[0].extentions!.risu_case_sensitive = false;
        originals()[0].loreCache!.data.push("new source cache");
        flushSync();
        expect(stored().loreOverrides).toEqual([{ entry: { ...source, id, content: "Edited while off" }, off: false }]);
        expect(row("Dragon").querySelector("textarea")!.value).toBe("Edited while off");
    },
);

it("keeps original rows dimmed and read-only without writing either record", () => {
    const source = entry("Read only", { activationPercent: 40, selective: true, secondkey: "second" });
    install({ globalLore: [source] });
    render();
    expect(pressed("Read only")).toBe(strings.original);
    expect(dimmed("Read only")).toBe(true);
    click(button("Read only"));
    const body = row("Read only");
    const inputs = [...body.querySelectorAll<HTMLInputElement>("input")];
    // Even on an old entry with activationPercent, the only numeric field is insertion order.
    expect(inputs.filter((input) => input.type === "number").map((input) => input.value)).toEqual(["100"]);
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) {
        expect(input.disabled).toBe(true);
        if (input.type === "checkbox") {
            input.click();
            input.checked = !input.checked;
            input.dispatchEvent(new Event("change", { bubbles: true }));
        } else edit(input, input.type === "number" ? "91" : "Attempted edit");
    }
    const prompt = body.querySelector("textarea")!;
    expect(prompt.readOnly).toBe(true);
    expect(prompt.closest(".opacity-60")).not.toBeNull();
    edit(prompt, "Attempted prompt edit");
    expect(originals()).toEqual([source]);
    click(button("Read only"));
    click(button("Read only"));
    expect(row("Read only").querySelector("textarea")!.value).toBe(source.content);
    expect(originals()).toEqual([source]);
    expect(stored()).not.toHaveProperty("loreOverrides");
    expect(characterWrites).not.toHaveBeenCalled();
    expect(chatWrites).not.toHaveBeenCalled();
});

it("turns an original off in one write and keeps that copy editable", () => {
    const source = entry("Dragon");
    install({ globalLore: [source] });
    render();
    setState("Dragon", strings.off);
    const id = originals()[0].id;
    expect(id).toBeTruthy();
    expect(stored().loreOverrides).toEqual([{ entry: { ...source, id }, off: true }]);
    expect(chatWrites).toHaveBeenCalledOnce();
    expect(characterWrites).toHaveBeenCalledOnce();
    expect(pressed("Dragon")).toBe(strings.off);
    expect(dimmed("Dragon")).toBe(false);
    click(button("Dragon"));
    expect(row("Dragon").querySelector("textarea")!.readOnly).toBe(false);
    expect(alertConfirm).not.toHaveBeenCalled();
});

it("releases an unedited override without a dialog, deciding after the chat loads", async () => {
    const source = entry("Dragon", { id: "dragon" });
    install({ globalLore: [source], overrides: [{ entry: source, off: false }] });
    render();
    setState("Dragon", strings.original);
    expect(pressed("Dragon")).toBe(strings.overridden);
    await settle();
    expect(alertConfirm).not.toHaveBeenCalled();
    expect(stored().loreOverrides).toEqual([]);
    expect(pressed("Dragon")).toBe(strings.original);
    expect(chatWrites).toHaveBeenCalledOnce();

    // An edit that lands while the chat loads makes the release ask first.
    setState("Dragon", strings.off);
    expect(stored().loreOverrides).toEqual([{ entry: source, off: true }]);
    setState("Dragon", strings.original);
    setChatMeta(ref, { loreOverrides: [{ entry: { ...source, content: "Edited meanwhile" }, off: true }] });
    flushSync();
    await settle();
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(strings.releaseConfirm);
    expect(stored().loreOverrides).toEqual([]);
    expect(pressed("Dragon")).toBe(strings.original);
    expect(characterWrites).not.toHaveBeenCalled();
});

it("holds a chat window through an edited override release confirmation", async () => {
    const source = entry("Dragon", { id: "dragon" });
    forgetCharacter(ref.chaId);
    install({ globalLore: [source], overrides: [{ entry: { ...source, content: "Edited" }, off: false }] });
    const fixture = chatWindowFixture(ref);
    fixture.stored.message = [
        { chatId: "m0", role: "user", data: "Older" },
        { chatId: "m1", role: "user", data: "Shown" },
    ];
    await fixture.page(1, 1);
    render();
    const accept = holdConfirmation();
    setState("Dragon", strings.original);
    await settle();
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(strings.releaseConfirm);
    expect(hasChatPin(ref)).toBe(true);
    accept(true);
    await settle();
    expect(hasChatPin(ref)).toBe(false);
    expect(stored().loreOverrides).toEqual([]);
    expect(fixture.fullReads()).toBe(0);
    expect(stored().message.map((row) => row.chatId)).toEqual(["m1"]);
});

it("confirms an edited release, keeps the old segment when cancelled, and removes every override with the id", async () => {
    const source = entry("Dragon", { id: "dragon" });
    const edited = { entry: { ...source, content: "Pinned prompt" }, off: false };
    const duplicate = { entry: source, off: true };
    install({ globalLore: [source], overrides: [edited, duplicate] });
    render();
    expect(pressed("Dragon")).toBe(strings.overridden);
    const cancel = holdConfirmation();
    setState("Dragon", strings.original);
    await settle();
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(strings.releaseConfirm);
    expect(pressed("Dragon")).toBe(strings.overridden);
    cancel(false);
    await settle();
    expect(pressed("Dragon")).toBe(strings.overridden);
    expect(stored().loreOverrides).toEqual([edited, duplicate]);
    expect(chatWrites).not.toHaveBeenCalled();

    const accept = holdConfirmation();
    setState("Dragon", strings.original);
    await settle();
    expect(chatWrites).not.toHaveBeenCalled();
    accept(true);
    await settle();
    expect(stored().loreOverrides).toEqual([]);
    expect(pressed("Dragon")).toBe(strings.original);
    click(button("Dragon"));
    expect(row("Dragon").querySelector("textarea")!.value).toBe(source.content);
    expect(row("Dragon").querySelector("textarea")!.readOnly).toBe(true);
    expect(originals()).toEqual([source]);
    expect(chatWrites).toHaveBeenCalledOnce();
    expect(characterWrites).not.toHaveBeenCalled();
});

it("writes nothing when a target changes during the dialog and keeps unrelated changes when it does not", async () => {
    const source = entry("Dragon", { id: "dragon" });
    const knight = entry("Knight", { id: "knight" });
    const edited = { entry: { ...source, content: "Pinned prompt" }, off: false };
    install({ globalLore: [source, knight], overrides: [edited] });
    render();
    // A server copy edits the target while the dialog is open: the user decides again.
    let accept = holdConfirmation();
    setState("Dragon", strings.original);
    await settle();
    const newer = { entry: { ...source, content: "Newer prompt" }, off: false };
    remoteOverrides([newer]);
    chatWrites.mockClear();
    accept(true);
    await settle();
    expect(stored().loreOverrides).toEqual([newer]);
    expect(pressed("Dragon")).toBe(strings.overridden);
    expect(chatWrites).not.toHaveBeenCalled();

    // An unrelated override added meanwhile survives the release.
    accept = holdConfirmation();
    setState("Dragon", strings.original);
    await settle();
    const knightOff = { entry: knight, off: true };
    remoteOverrides([newer, knightOff]);
    chatWrites.mockClear();
    accept(true);
    await settle();
    expect(stored().loreOverrides).toEqual([knightOff]);
    expect(pressed("Dragon")).toBe(strings.original);
    expect(pressed("Knight")).toBe(strings.off);
    expect(chatWrites).toHaveBeenCalledOnce();
    expect(characterWrites).not.toHaveBeenCalled();
});

it.each(["the other chat", "another character"])(
    "releases the captured chat's edited override when %s is selected during the dialog",
    async (selected) => {
        const source = entry("Dragon", { id: "dragon" });
        const override = { entry: { ...source, content: "Pinned prompt" }, off: false };
        install({ globalLore: [source], overrides: [override] });
        const otherBefore = copy(findChat(other)!);
        expect(otherBefore.loreOverrides).toEqual([override]);
        render(true);
        click(button(strings.title));
        const accept = holdConfirmation();
        setState("Dragon", strings.original);
        await settle();
        expect(alertConfirm).toHaveBeenCalledOnce();
        if (selected === "the other chat") selectChat(other.chaId, other.chatId);
        else selectCharacter("member");
        flushSync();
        chatWrites.mockClear();
        accept(true);
        await settle();
        expect(stored().loreOverrides).toEqual([]);
        expect(findChat(other)).toEqual(otherBefore);
        expect(chatWrites).toHaveBeenCalledOnce();
        expect(characterWrites).not.toHaveBeenCalled();
    },
);

it("writes nothing when the chat's owner is replaced during the dialog", async () => {
    const source = entry("Dragon", { id: "dragon" });
    const override = { entry: { ...source, content: "Pinned prompt" }, off: false };
    install({ globalLore: [source], overrides: [override] });
    render();
    const accept = holdConfirmation();
    setState("Dragon", strings.original);
    await settle();
    expect(alertConfirm).toHaveBeenCalledOnce();
    // A boot assembly replaces every held chat (same ids, another lifetime).
    const chats = [ref, other].map((chat) => ({
        characterId: chat.chaId,
        id: chat.chatId,
        revision: "r2",
        trashedAt: null,
        data: copy(findChat(chat)!) as Chat,
    }));
    assembleChats([{ chaId: ref.chaId }], chats, [
        { characterId: ref.chaId, revision: "o2", ids: [ref.chatId, other.chatId] },
    ]);
    flushSync();
    chatWrites.mockClear();
    accept(true);
    await settle();
    expect(stored().loreOverrides).toEqual([override]);
    expect(chatWrites).not.toHaveBeenCalled();
});

it("turns a folder off and on without touching member overrides, counting them in the indicator", () => {
    const root = entry("Folder", { mode: "folder", key: "root" });
    const inner = entry("Nested", { mode: "folder", key: "inner", folder: "root" });
    const a = entry("A", { id: "a", folder: "root" });
    const b = entry("B", { id: "b", folder: "inner" });
    const c = entry("C", { id: "c", folder: "inner" });
    const savedA = { entry: { ...a, content: "Already customized" }, off: true };
    const savedB = { entry: b, off: false };
    install({ globalLore: [root, a, inner, b, c], overrides: [savedA, savedB] });
    render();
    const all = ["Folder", "A", "Nested", "B", "C"];
    const states = () => all.map((name) => pressed(name));
    expect(indicator("Folder")).toBe(strings.changed(2));
    click(button("Folder"));
    click(button("Nested"));
    expect(row("Folder").contains(row("Nested"))).toBe(true);
    expect(row("Nested").contains(row("B"))).toBe(true);
    expect(indicator("Nested")).toBe(strings.changed(1));
    expect(group("C").hasAttribute("aria-describedby")).toBe(false);
    expect(states()).toEqual([strings.on, strings.off, strings.on, strings.overridden, strings.original]);
    expect(all.map(dimmed)).toEqual([false, false, false, false, true]);
    expect(all.map(notices)).toEqual([[], [], [], [], []]);

    // Off adds one folder override and leaves the members' own overrides.
    setState("Folder", strings.off);
    const rootId = originals()[0].id;
    expect(rootId).toBeTruthy();
    const rootOff = { entry: { ...root, id: rootId }, off: true };
    expect(stored().loreOverrides).toEqual([savedA, savedB, rootOff]);
    expect(states()).toEqual([strings.off, strings.off, strings.on, strings.overridden, strings.original]);
    expect(indicator("Folder")).toBe(`${strings.changed(2)} · ${strings.notApplied}`);
    expect(indicator("Nested")).toBe(`${strings.changed(1)} · ${strings.notApplied}`);
    expect(all.map(notices)).toEqual([[], ...Array(4).fill([strings.folderOffNotice])]);
    expect(all.map(dimmed)).toEqual([true, true, true, true, true]);

    // A nested folder has its own state, counted by the parent and untouched by it.
    setState("Nested", strings.off);
    const innerId = originals()[2].id;
    expect(innerId).toBeTruthy();
    const innerOff = { entry: { ...inner, id: innerId }, off: true };
    expect(stored().loreOverrides).toEqual([savedA, savedB, rootOff, innerOff]);
    expect(indicator("Folder")).toBe(`${strings.changed(3)} · ${strings.notApplied}`);
    expect(indicator("Nested")).toBe(`${strings.changed(1)} · ${strings.notApplied}`);

    // On removes only the folder's own override; every member returns to its previous state.
    setState("Folder", strings.on);
    expect(stored().loreOverrides).toEqual([savedA, savedB, innerOff]);
    expect(states()).toEqual([strings.on, strings.off, strings.off, strings.overridden, strings.original]);
    expect(indicator("Folder")).toBe(strings.changed(3));
    expect(indicator("Nested")).toBe(`${strings.changed(1)} · ${strings.notApplied}`);
    expect(all.map(notices)).toEqual([[], [], [], [strings.folderOffNotice], [strings.folderOffNotice]]);
    expect(all.map(dimmed)).toEqual([false, false, true, true, true]);
    expect(originals()).toEqual([{ ...root, id: rootId }, a, { ...inner, id: innerId }, b, c]);
    expect(characterWrites).toHaveBeenCalledTimes(2);
    expect(alertConfirm).not.toHaveBeenCalled();
});

it("flips an on folder override to off, turns an empty folder off, and groups nothing under a keyless folder", () => {
    const outer = entry("Outer", { id: "outer", mode: "folder", key: "outer" });
    const root = entry("Folder", { id: "root", mode: "folder", key: "root", folder: "outer" });
    const a = entry("A", { id: "a", folder: "root" });
    const empty = entry("Empty", { id: "empty", mode: "folder", key: "empty" });
    const keyless = entry("", { id: "keyless", mode: "folder", key: "" });
    const loose = entry("Loose", { id: "loose" });
    const blankFolder = entry("Blank folder key", { id: "blank", folder: "" });
    const looseOverride = { entry: loose, off: false };
    install({
        globalLore: [outer, root, a, empty, keyless, loose, blankFolder],
        overrides: [{ entry: root, off: false }, looseOverride],
    });
    render();
    click(button("Outer"));
    click(button("Folder"));
    expect(pressed("Folder")).toBe(strings.on);
    // An on folder override is not a change the enclosing folder counts.
    expect(indicator("Outer")).toBeNull();
    setState("Folder", strings.off);
    expect(stored().loreOverrides).toEqual([{ entry: root, off: true }, looseOverride]);
    expect(pressed("Folder")).toBe(strings.off);
    expect(indicator("Outer")).toBe(strings.changed(1));
    expect(notices("A")).toEqual([strings.folderOffNotice]);
    setState("Folder", strings.on);
    expect(stored().loreOverrides).toEqual([looseOverride]);
    expect(indicator("Outer")).toBeNull();

    expect(indicator("Empty")).toBeNull();
    setState("Empty", strings.off);
    const emptyOff = { entry: empty, off: true };
    expect(stored().loreOverrides).toEqual([looseOverride, emptyOff]);
    expect(indicator("Empty")).toBeNull();
    click(button("Empty"));
    expect(releaseAllButtons()).toHaveLength(0);

    // The unnamed folder is named by the same fallback as its row; it holds no entry.
    const unnamed = strings.unnamedFolder;
    click(button(unnamed));
    expect(row(unnamed).contains(row("Loose"))).toBe(false);
    expect(row(unnamed).contains(row("Blank folder key"))).toBe(false);
    expect(indicator(unnamed)).toBeNull();
    setState(unnamed, strings.off);
    expect(stored().loreOverrides).toEqual([looseOverride, emptyOff, { entry: keyless, off: true }]);
    expect(notices("Loose")).toEqual([]);
    expect(notices("Blank folder key")).toEqual([]);
    expect(pressed("Loose")).toBe(strings.overridden);
    expect(characterWrites).not.toHaveBeenCalled();
    expect(alertConfirm).not.toHaveBeenCalled();
});

it("shows folders in a key cycle once and counts the other folder's off state", () => {
    const x = entry("X", { id: "x", mode: "folder", key: "x", folder: "y" });
    const y = entry("Y", { id: "y", mode: "folder", key: "y", folder: "x" });
    const m = entry("M", { id: "m", folder: "y" });
    install({ globalLore: [x, y, m], overrides: [{ entry: m, off: false }] });
    render();
    const shown = () => [...target.querySelectorAll("button[aria-expanded]")].map((e) => e.textContent?.trim());
    expect(shown()).toEqual(["X"]);
    click(button("X"));
    click(button("Y"));
    expect(shown()).toEqual(["X", "Y", "M"]);
    expect(row("X").contains(row("Y"))).toBe(true);
    expect(row("Y").contains(row("M"))).toBe(true);
    expect(indicator("X")).toBe(strings.changed(1));
    expect(indicator("Y")).toBe(strings.changed(1));
    setState("Y", strings.off);
    expect(stored().loreOverrides).toEqual([
        { entry: m, off: false },
        { entry: y, off: true },
    ]);
    expect(indicator("X")).toBe(`${strings.changed(2)} · ${strings.notApplied}`);
    expect(indicator("Y")).toBe(`${strings.changed(1)} · ${strings.notApplied}`);
    expect(notices("X")).toEqual([strings.folderOffNotice]);
    expect(notices("M")).toEqual([strings.folderOffNotice]);
    setState("X", strings.off);
    expect(indicator("Y")).toBe(`${strings.changed(2)} · ${strings.notApplied}`);
    expect(pressed("M")).toBe(strings.overridden);
});

it("bulk release confirms with the count and releases the overrides inside the folder, not its own state", async () => {
    const root = entry("Folder", { id: "root", mode: "folder", key: "root" });
    const inner = entry("Nested", { id: "inner", mode: "folder", key: "inner", folder: "root" });
    const a = entry("A", { id: "a", folder: "root" });
    const b = entry("B", { id: "b", folder: "inner" });
    const c = entry("C", { id: "c", folder: "inner" });
    const outside = entry("Outside", { id: "outside" });
    const savedA = { entry: { ...a, content: "Already customized" }, off: true };
    const savedB = { entry: b, off: false };
    const innerOff = { entry: inner, off: true };
    const rootOff = { entry: root, off: true };
    const outsideOn = { entry: outside, off: false };
    install({ globalLore: [root, a, inner, b, c, outside], overrides: [savedA, rootOff, savedB, innerOff, outsideOn] });
    render();
    expect(releaseAllButtons()).toHaveLength(0);
    click(button("Folder"));
    click(button("Nested"));
    expect(releaseAllButtons()).toHaveLength(2);
    expect(row("Folder").contains(releaseAllButtons()[0])).toBe(true);
    expect(row("Nested").contains(releaseAllButtons()[1])).toBe(true);

    const cancel = holdConfirmation();
    click(releaseAllButtons()[0]);
    await settle();
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(strings.releaseAllConfirm(3));
    cancel(false);
    await settle();
    expect(stored().loreOverrides).toEqual([savedA, rootOff, savedB, innerOff, outsideOn]);
    expect(chatWrites).not.toHaveBeenCalled();

    const accept = holdConfirmation();
    click(releaseAllButtons()[0]);
    await settle();
    expect(stored().loreOverrides).toHaveLength(5);
    accept(true);
    await settle();
    expect(stored().loreOverrides).toEqual([rootOff, outsideOn]);
    expect(pressed("Folder")).toBe(strings.off);
    expect(indicator("Folder")).toBeNull();
    expect(releaseAllButtons()).toHaveLength(0);
    expect(["A", "Nested", "B", "C", "Outside"].map((name) => pressed(name))).toEqual([
        strings.original,
        strings.on,
        strings.original,
        strings.original,
        strings.overridden,
    ]);
    expect(chatWrites).toHaveBeenCalledOnce();
    expect(characterWrites).not.toHaveBeenCalled();
});

it("turns off every entry inside a folder on its own, keeping edits and leaving folder states", () => {
    const outside = entry("Outside", { id: "shared-id" });
    const root = entry("Folder", { id: "root", mode: "folder", key: "root" });
    const inner = entry("Nested", { id: "inner", mode: "folder", key: "inner", folder: "root" });
    const a = entry("A", { id: "a", folder: "root" });
    const b = entry("B", { id: "b", folder: "inner" });
    const c = entry("C", { id: "c", folder: "inner" });
    const d = entry("D", { id: "shared-id", folder: "inner" });
    const savedA = { entry: { ...a, content: "Already customized" }, off: false };
    const savedC = { entry: c, off: true };
    const innerOff = { entry: inner, off: true };
    install({ globalLore: [outside, root, a, inner, b, c, d], overrides: [savedA, savedC, innerOff] });
    render();
    expect(turnOffAllButtons()).toHaveLength(0);
    click(button("Folder"));
    click(button("Nested"));
    expect(turnOffAllButtons()).toHaveLength(2);
    expect(row("Folder").contains(turnOffAllButtons()[0])).toBe(true);
    expect(row("Nested").contains(turnOffAllButtons()[1])).toBe(true);

    releases.push(beginLocalSend(ref)!);
    flushSync();
    expect(turnOffAllButtons().map((element) => element.disabled)).toEqual([true, true]);
    click(turnOffAllButtons()[0]);
    expect(alertError).not.toHaveBeenCalled();
    expect(stored().loreOverrides).toEqual([savedA, savedC, innerOff]);
    expect(chatWrites).not.toHaveBeenCalled();
    releases.pop()!();
    flushSync();

    expect(turnOffAllButtons().map((element) => element.disabled)).toEqual([false, false]);
    click(turnOffAllButtons()[0]);
    const dId = originals()[6].id;
    expect(dId).toBeTruthy();
    expect(dId).not.toBe("shared-id");
    expect(stored().loreOverrides).toEqual([
        { ...savedA, off: true },
        savedC,
        innerOff,
        { entry: b, off: true },
        { entry: { ...d, id: dId }, off: true },
    ]);
    expect(["Folder", "Nested", "A", "B", "C", "D", "Outside"].map((name) => pressed(name))).toEqual([
        strings.on,
        strings.off,
        strings.off,
        strings.off,
        strings.off,
        strings.off,
        strings.original,
    ]);
    expect(indicator("Folder")).toBe(strings.changed(5));
    expect(turnOffAllButtons()).toHaveLength(0);
    expect(chatWrites).toHaveBeenCalledOnce();
    expect(characterWrites).toHaveBeenCalledOnce();
    expect(alertConfirm).not.toHaveBeenCalled();
});

it("keeps the last remaining owner id when turning off duplicates in one folder", () => {
    const root = entry("Folder", { mode: "folder", key: "root" });
    const books = ["A", "B", "C"].map((name) => entry(name, { id: "shared-id", folder: "root" }));
    install({ globalLore: [root, ...books] });
    render();
    click(button("Folder"));
    click(turnOffAllButtons()[0]);
    const members = originals().slice(1);
    expect(members[2].id).toBe("shared-id");
    expect(new Set(members.map((book) => book.id)).size).toBe(3);
    expect(stored().loreOverrides).toEqual(members.map((entry) => ({ entry, off: true })));
    expect(characterWrites).toHaveBeenCalledTimes(2);
});

it("turns off only snapshot entries that can be pinned without assigning ids", async () => {
    const root = entry("Folder", { mode: "folder", key: "root" });
    const valid = entry("Unique", { id: "unique", folder: "root" });
    const missing = entry("Missing", { folder: "root" });
    const duplicates = ["A", "B"].map((name) => entry(name, { id: "shared-id", folder: "root" }));
    install({ globalLore: [] });
    listVersion();
    readRefs.mockResolvedValueOnce({ epoch: "", items: [versionRecord("v1", [root, missing, valid, ...duplicates])] });
    setChatMeta(ref, { characterVersionId: "v1" });
    render();
    await settle();
    characterWrites.mockClear();
    click(button("Folder"));
    click(turnOffAllButtons()[0]);
    expect(stored().loreOverrides).toEqual([{ entry: valid, off: true }]);
    expect(characterWrites).not.toHaveBeenCalled();
});

it.each(["delete", "move"] as const)("resolves a windowed chat's orphan on the first confirmed %s", async (action) => {
    const orphan = { entry: entry("Lost", { id: "lost" }), off: false };
    forgetCharacter(ref.chaId);
    install({ globalLore: [], overrides: [orphan] });
    const fixture = chatWindowFixture(ref);
    fixture.stored.message = Array.from({ length: 31 }, (_, index) => ({
        chatId: `m${index}`,
        role: "user",
        data: `Line ${index}`,
    }));
    await fixture.page(1, 30);
    render(true);
    expect(stored().message).toHaveLength(30);

    click(button(strings[action]));
    await settle();
    expect(alertConfirm).toHaveBeenCalledOnce();
    expect(alertError).not.toHaveBeenCalled();
    expect(stored().loreOverrides).toEqual([]);
    expect(stored().localLore.map((book) => book.content)).toEqual(action === "move" ? [orphan.entry.content] : []);
    expect(fixture.fullReads()).toBe(0);
});

it("moves an on orphan atomically with a fresh id, unchanged mode and no folder; an off orphan can only be deleted", async () => {
    const movable = { entry: entry("Lost on", { id: "lost-on", folder: "gone", mode: "constant" }), off: false };
    const off = { entry: entry("Lost off", { id: "lost-off" }), off: true };
    const survivor = entry("Survivor", { id: "survivor" });
    const local = entry("Existing local", { id: "local" });
    // Start with a persisted chat and an empty queue before inspecting the move's save group.
    forgetCharacter(ref.chaId);
    install({ globalLore: [survivor], overrides: [movable, off], localLore: [local] });
    const revision = "e:1:1";
    seedChats(
        [ref, other].map(({ chaId, chatId }) => ({ characterId: chaId, id: chatId, revision })),
        [{ characterId: ref.chaId, ids: [ref.chatId, other.chatId], revision }],
    );
    render();
    const orphanRow = (name: string) =>
        [...target.querySelectorAll("p")].find((element) => element.textContent?.trim() === name)!.parentElement!;
    expect(orphanRow("Lost on").textContent).toContain(strings.originalDeleted);
    expect(orphanRow("Lost off").textContent).toContain(strings.originalDeleted);
    expect(
        orphanRow("Lost on").compareDocumentPosition(button("Survivor")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(orphanRow("Lost off").textContent).not.toContain(strings.move);
    const writes: { localLore: unknown; loreOverrides: unknown }[] = [];
    setChatWorkListener(() =>
        writes.push(copy({ localLore: stored().localLore, loreOverrides: stored().loreOverrides })),
    );

    click(button(strings.move, orphanRow("Lost on")));
    await settle();
    expect(alertConfirm).toHaveBeenCalledWith(strings.moveConfirm);
    const moved = stored().localLore[1];
    expect(moved.id).toEqual(expect.any(String));
    expect(moved.id).toBeTruthy();
    expect(["lost-on", "lost-off", "local", "survivor"]).not.toContain(moved.id);
    const { folder: _folder, ...expected } = movable.entry;
    expect(moved).toEqual({ ...expected, id: moved.id });
    expect(moved).not.toHaveProperty("folder");
    const localLore = [local, { ...expected, id: moved.id }];
    const afterMove = { localLore, loreOverrides: [off] };
    expect(copy({ localLore: stored().localLore, loreOverrides: stored().loreOverrides })).toEqual(afterMove);
    expect(writes).toEqual([afterMove, afterMove]);
    const { groups } = takeChatWork(new Set());
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ characterId: ref.chaId, chatId: ref.chatId, baseRevision: revision });
    expect(groups[0].ops).toEqual([
        { op: "patchLore", field: "localLore", order: [local.id, moved.id], set: { [moved.id!]: moved } },
        { op: "patchLore", field: "loreOverrides", order: [off.entry.id], remove: [movable.entry.id] },
    ]);

    click(button(strings.delete, orphanRow("Lost off")));
    await settle();
    expect(alertConfirm).toHaveBeenCalledWith(strings.deleteConfirm);
    expect(stored().loreOverrides).toEqual([]);
    expect(stored().localLore).toEqual(localLore);
    expect(writes).toEqual([afterMove, afterMove, { localLore, loreOverrides: [] }]);
    expect(originals()).toEqual([survivor]);
    expect(characterWrites).not.toHaveBeenCalled();
    forgetCharacter(ref.chaId);
});

it("opens the collapsed section for orphans on chat selection and when an original is deleted", () => {
    const source = entry("Dragon", { id: "dragon" });
    const orphan = { entry: entry("Already deleted", { id: "gone" }), off: false };
    install({ globalLore: [source], overrides: [{ entry: source, off: false }] });
    setChatMeta(other, { loreOverrides: [orphan] });
    render(true);
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("false");
    expect(target.textContent).not.toContain(strings.hint);
    selectChat(other.chaId, other.chatId);
    flushSync();
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("true");
    expect(target.textContent).toContain(strings.originalDeleted);
    click(button(strings.title));
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("false");
    selectChat(ref.chaId, ref.chatId);
    flushSync();
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("false");
    selectedCharacter()!.globalLore = [];
    flushSync();
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("true");
    expect(target.textContent).toContain(strings.originalDeleted);
});

it("keeps a local activation effective when CHAT has only a child link", async () => {
    const source = entry("Dragon", { id: "dragon", key: "cave" });
    install({ globalLore: [source] });
    settings.ui.bulkEnabling = true;
    render(true);
    click(button(language.character));
    click(button("Dragon"));
    click(checkbox(language.alwaysActiveInChat)!);
    expect(await previewPrompts()).toEqual([source.content]);

    chatWrites.mockClear();
    click(button("CHAT"));
    expect(await previewPrompts()).toEqual([source.content]);
    expect(checkbox(language.alwaysActiveInChat)!.checked).toBe(true);
    expect(chatWrites).not.toHaveBeenCalled();
});

it("shows off precedence on the override, the chat child row and the character activation control", () => {
    const source = entry("Dragon", { id: "dragon", useRegex: false });
    const child = entry("", { id: "dragon", mode: "child", alwaysActive: true });
    install({ globalLore: [source], overrides: [{ entry: source, off: false }], localLore: [child] });
    render(true);
    click(button(strings.title));
    expect(target.textContent).not.toContain(strings.offNotice);
    expect(target.textContent).not.toContain(strings.linkOffNotice);
    // There is also a child row named Dragon. The expanded button identifies the override row.
    const header = [...target.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find(
        (element) => element.textContent?.trim() === "Dragon",
    )!;
    const overrideRow = header.parentElement!.parentElement!;
    setState("Dragon", strings.off, overrideRow);
    expect(stored().loreOverrides![0].off).toBe(true);
    expect(pressed("Dragon", overrideRow)).toBe(strings.off);
    expect(overrideRow.textContent).toContain(strings.offNotice);
    const childRow = target.querySelector<HTMLElement>("[data-risu-idx]")!;
    expect(childRow.textContent).toContain(strings.linkOffNotice);
    click(button(language.character));
    click(button("Dragon"));
    expect(checkbox(language.alwaysActiveInChat)!.checked).toBe(true);
    expect(target.textContent).toContain(strings.linkOffNotice);
    expect(stored().localLore).toEqual([child]);
    expect(originals()).toEqual([source]);
});

it.each(["local send", "followed job"] as const)(
    "disables every state control and override field during a %s, keeping the old segments until it ends",
    (kind) => {
        const source = entry("No id");
        const pinned = entry("Pinned", { id: "pinned" });
        const folder = entry("Folder", { id: "folder", mode: "folder", key: "folder" });
        const orphan = { entry: entry("Orphan", { id: "orphan" }), off: false };
        const override = { entry: pinned, off: false };
        install({ globalLore: [source, pinned, folder], overrides: [override, orphan] });
        render();
        click(button("Pinned"));
        const segments = () => [...target.querySelectorAll<HTMLButtonElement>("[data-segment-btn]")];
        const overrideFields = () => [
            ...row("Pinned").querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"),
        ];
        const orphanButtons = () => [button(strings.delete), button(strings.move)];
        expect(overrideFields().length).toBeGreaterThan(0);
        if (kind === "local send") releases.push(beginLocalSend(ref)!);
        else followedJobs.set(new Map([["job", chatStatusKey(ref)]]));
        flushSync();
        expect(segments().every((element) => element.disabled)).toBe(true);
        expect(overrideFields().every((element) => element.disabled || element.readOnly)).toBe(true);
        expect(orphanButtons().every((element) => element.disabled)).toBe(true);
        setState("No id", strings.off);
        setState("Pinned", strings.off);
        setState("Pinned", strings.original);
        setState("Folder", strings.off);
        click(button(strings.delete));
        expect(alertError).not.toHaveBeenCalled();
        expect(alertConfirm).not.toHaveBeenCalled();
        expect(pressed("No id")).toBe(strings.original);
        expect(pressed("Pinned")).toBe(strings.overridden);
        expect(pressed("Folder")).toBe(strings.on);
        expect(originals()).toEqual([source, pinned, folder]);
        expect(stored().loreOverrides).toEqual([override, orphan]);
        expect(chatWrites).not.toHaveBeenCalled();
        expect(characterWrites).not.toHaveBeenCalled();

        if (kind === "local send") releases.pop()!();
        else followedJobs.set(new Map());
        flushSync();
        expect(segments().some((element) => element.disabled)).toBe(false);
        expect(overrideFields().some((element) => element.disabled || element.readOnly)).toBe(false);
        expect(orphanButtons().some((element) => element.disabled)).toBe(false);
    },
);

function versionRecord(id: string, globalLore: loreBook[], revision = "rv1") {
    return {
        kind: RESOURCE_KIND.characterVersions,
        id,
        revision,
        data: {
            id,
            characterId: ref.chaId,
            label: id,
            createdAt: 1,
            card: { name: "Snapshot", globalLore },
        },
    };
}

function deferredAnswer<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function listVersion() {
    const owner = selectedCharacter()!;
    if (owner.type === "group") throw new Error("Expected a character");
    owner.versions = [{ id: "v1", label: "V1", characterVersion: "v1", createdAt: 1 }];
}

it("restores a disabled snapshot-only child from its chat row after the send fence drops", async () => {
    const parent = entry("Snapshot lore", { id: "old", key: "castle" });
    const child = entry("", { id: parent.id, mode: "child" });
    const plain = entry("Unrelated", { id: parent.id });
    install({ globalLore: [], localLore: [plain, child] });
    settings.ui.localActivationInGlobalLorebook = false;
    listVersion();
    readRefs.mockResolvedValueOnce({ epoch: "", items: [versionRecord("v1", [parent])] });
    setChatMeta(ref, { characterVersionId: "v1" });
    render(true);
    await settle();
    expect(await previewPrompts()).toEqual([]);
    const enable = button(language.enable, row(parent.comment));
    chatWrites.mockClear();
    releases.push(beginLocalSend(ref)!);
    flushSync();
    expect(enable.disabled).toBe(true);
    click(enable);
    expect(chatWrites).not.toHaveBeenCalled();

    releases.pop()!();
    flushSync();
    click(enable);
    expect(stored().localLore).toEqual([plain, { ...child, alwaysActive: true }]);
    expect(chatWrites).toHaveBeenCalledOnce();
    expect(await previewPrompts()).toEqual([parent.content]);
    expect(row(parent.comment).textContent).not.toContain(language.enable);
    expect(originals()).toEqual([]);
});

it("withholds child recovery during snapshot reads, after failure, and for missing or disabled parents", async () => {
    const parent = entry("Head lore", { id: "head" });
    const child = entry("", { id: parent.id, mode: "child" });
    install({ globalLore: [parent], localLore: [child] });
    listVersion();
    const snapshot = deferredAnswer<{ epoch: string; items: unknown[] }>();
    readRefs.mockReturnValueOnce(snapshot.promise);
    render(true);
    const stale = button(language.enable, row(parent.comment));
    setChatMeta(ref, { characterVersionId: "v1" });
    click(stale);
    expect(stored().localLore).toEqual([child]);
    click(button(strings.title));
    expect(target.textContent).toContain(language.loading);
    expect(target.textContent).not.toContain(language.enable);
    await settle();
    snapshot.reject(new Error("read failed"));
    await settle();
    expect(target.textContent).toContain(language.characterVersions.loadFailed);
    expect(target.textContent).not.toContain(language.enable);

    readRefs.mockResolvedValueOnce({ epoch: "", items: [versionRecord("v1", [], "r2")] });
    noteRemoteCharacterVersion("v1", "r2");
    await settle();
    expect(target.textContent).toContain(strings.empty);
    expect(target.textContent).not.toContain(language.enable);

    noteRemoteCharacterVersion("v1", null);
    flushSync();
    expect(target.textContent).toContain(language.characterVersions.pinnedGoneNotice);
    expect(target.textContent).not.toContain(language.enable);

    setChatMeta(ref, { loreOverrides: [{ entry: parent, off: true }] }, ["characterVersionId"]);
    flushSync();
    expect(target.textContent).toContain(strings.linkOffNotice);
    expect(target.textContent).not.toContain(language.enable);
    expect(stored().localLore).toEqual([child]);
});

it("offers local activation only for entries the selected card can link by id", async () => {
    const shared = entry("Shared", { id: "shared" });
    const later = entry("Head only", { id: "later" });
    const idless = entry("No id");
    const older = { ...shared, content: "From the pinned version" };
    install({ globalLore: [shared, later, idless] });
    listVersion();
    const snapshot = deferredAnswer<{ epoch: string; items: unknown[] }>();
    readRefs.mockReturnValueOnce(snapshot.promise);
    render(true);
    click(button(language.character));
    for (const book of originals()) click(button(book.comment));
    const activation = (name: string) => checkbox(language.alwaysActiveInChat, row(name));
    const stale = activation(later.comment)!;

    setChatMeta(ref, { characterVersionId: "v1" });
    // The old control can still receive a change before Svelte updates the row.
    click(stale);
    const whileLoading = activation(shared.comment);
    snapshot.resolve({ epoch: "", items: [versionRecord("v1", [older])] });
    await settle();
    expect(stored().localLore).toEqual([]);
    expect(whileLoading).toBeUndefined();
    expect(activation(later.comment)).toBeUndefined();
    expect(activation(idless.comment)).toBeUndefined();
    expect(originals()[2].id).toBeUndefined();

    click(activation(shared.comment)!);
    expect(stored().localLore).toEqual([expect.objectContaining({ mode: "child", id: shared.id })]);
    expect(await previewPrompts()).toEqual([older.content]);
    click(activation(shared.comment)!);
    expect(stored().localLore).toEqual([]);

    setChatMeta(ref, {}, ["characterVersionId"]);
    flushSync();
    click(activation(idless.comment)!);
    expect(originals()[2].id).toBeTruthy();
    expect(stored().localLore[0].id).toBe(originals()[2].id);
});

it("keeps loading, failed, and missing pinned snapshots collapsed without false orphans, renders status text, and auto-opens once settled with genuine orphans", async () => {
    const headEntry = entry("Head only", { id: "head-only" });
    const snapEntry = entry("Snapshot entry", { id: "snap-entry" });
    const genuineOrphan = { entry: entry("Snap orphan", { id: "snap-orphan" }), off: false };
    const snapOverride = { entry: snapEntry, off: false };
    const vLoading = deferredAnswer<{ epoch: string; items: unknown[] }>();
    const vWithOrphan = deferredAnswer<{ epoch: string; items: unknown[] }>();

    readRefs.mockImplementation(async (refs: { id: string }[]) => {
        const id = refs[0]?.id;
        if (id === "v-ready") return await vLoading.promise;
        if (id === "v-failed") throw new Error("network down");
        if (id === "v-orphan") return await vWithOrphan.promise;
        return { epoch: "", items: [] };
    });

    installFlatDatabaseWithChats({
        localActivationInGlobalLorebook: true,
        characters: [
            {
                chaId: ref.chaId,
                name: "Owner",
                type: "character",
                globalLore: [headEntry],
                versions: [
                    { id: "v-ready", label: "Ready", characterVersion: "v-ready", createdAt: 1 },
                    { id: "v-failed", label: "Failed", characterVersion: "v-failed", createdAt: 2 },
                    { id: "v-orphan", label: "Orphan", characterVersion: "v-orphan", createdAt: 3 },
                ],
                chats: [
                    {
                        id: "unpinned-orphan",
                        name: "unpinned-orphan",
                        note: "",
                        message: [],
                        localLore: [],
                        loreOverrides: [{ entry: entry("Head orphan", { id: "head-orphan" }), off: false }],
                    },
                    {
                        id: "pinned-loading-clean",
                        name: "pinned-loading-clean",
                        note: "",
                        message: [],
                        localLore: [],
                        characterVersionId: "v-ready",
                        loreOverrides: [snapOverride],
                    },
                    {
                        id: "pinned-failed",
                        name: "pinned-failed",
                        note: "",
                        message: [],
                        localLore: [],
                        characterVersionId: "v-failed",
                        loreOverrides: [snapOverride],
                    },
                    {
                        id: "pinned-missing",
                        name: "pinned-missing",
                        note: "",
                        message: [],
                        localLore: [],
                        characterVersionId: "v-missing",
                        loreOverrides: [snapOverride],
                    },
                    {
                        id: "pinned-with-orphan",
                        name: "pinned-with-orphan",
                        note: "",
                        message: [],
                        localLore: [],
                        characterVersionId: "v-orphan",
                        loreOverrides: [snapOverride, genuineOrphan],
                    },
                ],
            },
        ],
    });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, "unpinned-orphan");
    render(true);
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("true");

    // Switching to a loading pinned chat collapses the accordion and renders loading status without false orphans.
    selectChat(ref.chaId, "pinned-loading-clean");
    flushSync();
    await Promise.resolve();
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("false");
    click(button(strings.title));
    expect(target.textContent).toContain(language.loading);
    expect(target.textContent).not.toContain(strings.originalDeleted);
    expect(target.textContent).not.toContain(strings.empty);

    // Resolving the snapshot with snapEntry shows no orphans and keeps the accordion collapsed on revisit.
    vLoading.resolve({ epoch: "", items: [versionRecord("v-ready", [snapEntry])] });
    await settle();
    expect(target.textContent).toContain("Snapshot entry");
    expect(target.textContent).not.toContain(strings.originalDeleted);
    click(button(strings.title));
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("false");

    // Failed snapshot stays collapsed and shows loadFailed status.
    selectChat(ref.chaId, "pinned-failed");
    await settle();
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("false");
    click(button(strings.title));
    expect(target.textContent).toContain(language.characterVersions.loadFailed);
    expect(target.textContent).not.toContain(strings.originalDeleted);
    expect(target.textContent).not.toContain(strings.empty);

    // Missing snapshot stays collapsed and shows pinnedGoneNotice status.
    selectChat(ref.chaId, "pinned-missing");
    await settle();
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("false");
    click(button(strings.title));
    expect(target.textContent).toContain(language.characterVersions.pinnedGoneNotice);
    expect(target.textContent).not.toContain(strings.originalDeleted);
    expect(target.textContent).not.toContain(strings.empty);

    // Loading snapshot with genuine orphan starts collapsed and auto-opens once settled.
    selectChat(ref.chaId, "pinned-with-orphan");
    flushSync();
    await Promise.resolve();
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("false");
    vWithOrphan.resolve({ epoch: "", items: [versionRecord("v-orphan", [snapEntry])] });
    await settle();
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("true");
    expect(target.textContent).toContain(strings.originalDeleted);
    expect(target.textContent).toContain("Snap orphan");
});

it("preserves collapsed overrides state across temporary re-loading of the same pinned chat until a new orphan appears", async () => {
    const snapEntry = entry("Snapshot entry", { id: "snap-entry" });
    const firstOrphan = { entry: entry("First orphan", { id: "orphan-1" }), off: false };
    const secondOrphan = { entry: entry("Second orphan", { id: "orphan-2" }), off: false };

    let nextRead: Promise<{ epoch: string; items: unknown[] }> = Promise.resolve({
        epoch: "",
        items: [versionRecord("v1", [snapEntry, secondOrphan.entry], "r1")],
    });
    readRefs.mockImplementation(async () => await nextRead);

    installFlatDatabaseWithChats({
        localActivationInGlobalLorebook: true,
        characters: [
            {
                chaId: ref.chaId,
                name: "Owner",
                type: "character",
                globalLore: [],
                versions: [{ id: "v1", label: "V1", characterVersion: "v1", createdAt: 1 }],
                chats: [
                    {
                        id: ref.chatId,
                        name: ref.chatId,
                        note: "",
                        message: [],
                        localLore: [],
                        characterVersionId: "v1",
                        loreOverrides: [firstOrphan, secondOrphan],
                    },
                ],
            },
        ],
    });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, ref.chatId);
    render(true);
    await settle();
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("true");

    // User collapses the accordion while viewing the settled snapshot with 1 orphan.
    click(button(strings.title));
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("false");

    // Snapshot enters loading again on the same chat; reloading with the same orphan stays collapsed.
    const reloadSame = deferredAnswer<{ epoch: string; items: unknown[] }>();
    nextRead = reloadSame.promise;
    noteRemoteCharacterVersion("v1", "r2");
    await settle();
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("false");
    reloadSame.resolve({ epoch: "", items: [versionRecord("v1", [snapEntry, secondOrphan.entry], "r2")] });
    await settle();
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("false");

    // Reloading with a new orphan opens the accordion.
    nextRead = Promise.resolve({ epoch: "", items: [versionRecord("v1", [snapEntry], "r3")] });
    noteRemoteCharacterVersion("v1", "r3");
    await settle();
    expect(button(strings.title).getAttribute("aria-expanded")).toBe("true");
    expect(target.textContent).toContain("Second orphan");
});

it("cancels resolveOrphan when the pinned snapshot is invalidated, switches version, or restores the original in flight", async () => {
    const snapEntry = entry("Snapshot entry", { id: "snap-entry" });
    const orphanEntry = entry("Orphan", { id: "orphan-id" });
    const orphan = { entry: orphanEntry, off: false };
    let v1Answer = Promise.resolve({ epoch: "", items: [versionRecord("v1", [snapEntry], "r1")] });
    readRefs.mockImplementation(async (refs: { id: string }[]) => {
        if (refs[0]?.id === "v2") return { epoch: "", items: [versionRecord("v2", [snapEntry], "r1")] };
        return await v1Answer;
    });

    installFlatDatabaseWithChats({
        localActivationInGlobalLorebook: true,
        characters: [
            {
                chaId: ref.chaId,
                name: "Owner",
                type: "character",
                globalLore: [],
                versions: [
                    { id: "v1", label: "V1", characterVersion: "v1", createdAt: 1 },
                    { id: "v2", label: "V2", characterVersion: "v2", createdAt: 2 },
                ],
                chats: [
                    {
                        id: ref.chatId,
                        name: ref.chatId,
                        note: "",
                        message: [],
                        localLore: [],
                        characterVersionId: "v1",
                        loreOverrides: [orphan],
                    },
                ],
            },
        ],
    });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, ref.chatId);
    render();
    await settle();
    setChatWorkListener(chatWrites);

    // 1) Snapshot deleted/invalidated while confirmation is open: delete cancels.
    let accept = holdConfirmation();
    click(button(strings.delete));
    await settle();
    noteRemoteCharacterVersion("v1", null);
    flushSync();
    chatWrites.mockClear();
    accept(true);
    await settle();
    expect(stored().loreOverrides).toEqual([orphan]);
    expect(chatWrites).not.toHaveBeenCalled();

    // Restore v1 and pre-warm v2, then switch pin to v2 during move confirmation: move cancels.
    v1Answer = Promise.resolve({ epoch: "", items: [versionRecord("v1", [snapEntry], "r2")] });
    noteRemoteCharacterVersion("v1", "r2");
    await settle();
    setChatMeta(ref, { characterVersionId: "v2" });
    await settle();
    setChatMeta(ref, { characterVersionId: "v1" });
    await settle();
    accept = holdConfirmation();
    click(button(strings.move));
    await settle();
    setChatMeta(ref, { characterVersionId: "v2" });
    flushSync();
    chatWrites.mockClear();
    accept(true);
    await settle();
    expect(stored().loreOverrides).toEqual([orphan]);
    expect(stored().localLore).toEqual([]);
    expect(chatWrites).not.toHaveBeenCalled();

    // 3) Snapshot reloads during confirmation with the original entry present again: delete cancels.
    setChatMeta(ref, { characterVersionId: "v1" });
    await settle();
    accept = holdConfirmation();
    click(button(strings.delete));
    await settle();
    v1Answer = Promise.resolve({ epoch: "", items: [versionRecord("v1", [snapEntry, orphanEntry], "r3")] });
    noteRemoteCharacterVersion("v1", "r3");
    await settle();
    chatWrites.mockClear();
    accept(true);
    await settle();
    expect(stored().loreOverrides).toEqual([orphan]);
    expect(chatWrites).not.toHaveBeenCalled();
});
