// @vitest-environment happy-dom

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The per-client selection store (`selection.svelte.ts`). It is browser state, never sent to the
// server: `sessionStorage` holds this tab's choice (read first), `localStorage` the browser's last
// choice (the start of a new tab). Storage that is missing, throws, or holds junk must never break
// the app: the selection then starts empty and is resolved against the collections
// (`reconcileSelection`). The stored shape holds the prompt preset, the model preset, the persona,
// and the lorebook page. The last two blocks check the tab's selected character against the trash, and
// that a switch first lets a focused text box store its edit.

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { typeWithPendingChange } from "src/lib/UI/tests/pendingChange";
import {
    canSelectCharacter,
    loadSelection,
    persistSelection,
    selectCharacter,
    selection,
    selectLoreBookPage,
    selectModelPreset,
    selectPersona,
    selectPreset,
    setChatOpen,
} from "../selection.svelte";

const KEY = "risu-selection";
const stored = (storage: Storage) => JSON.parse(storage.getItem(KEY) ?? "null");
// The in-memory selection also holds the tab's character, which is never stored.
const empty = { presetId: "", modelPresetId: "", personaId: "", loreBookPage: 0, characterId: null, chatOpen: false };

/** Runs `run` while both storages throw on every call (a quota error, a denied private mode). */
function withThrowingStorages(run: () => void) {
    const throwing = new Proxy({} as Storage, {
        get() {
            return () => {
                throw new Error("storage unavailable");
            };
        },
    });
    const descriptors = ["sessionStorage", "localStorage"].map((name) => [
        name,
        Object.getOwnPropertyDescriptor(window, name),
    ]) as [string, PropertyDescriptor | undefined][];
    for (const [name] of descriptors) {
        Object.defineProperty(window, name, { configurable: true, get: () => throwing });
    }
    try {
        run();
    } finally {
        for (const [name, descriptor] of descriptors) {
            if (descriptor) {
                Object.defineProperty(window, name, descriptor);
            }
        }
    }
}

beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    selectPreset("");
    selectModelPreset("");
    selectPersona("");
    selectLoreBookPage(0);
    sessionStorage.clear();
    localStorage.clear();
});

describe("loadSelection", () => {
    it("starts empty when nothing is stored", () => {
        loadSelection();
        expect(selection).toEqual(empty);
    });

    it("reads this tab's sessionStorage first and the browser's localStorage otherwise", () => {
        localStorage.setItem(
            KEY,
            JSON.stringify({ presetId: "last", modelPresetId: "last-m", personaId: "last-p", loreBookPage: 2 }),
        );
        loadSelection();
        expect(selection).toEqual({
            presetId: "last",
            modelPresetId: "last-m",
            personaId: "last-p",
            loreBookPage: 2,
            characterId: null,
            chatOpen: false,
        });

        sessionStorage.setItem(
            KEY,
            JSON.stringify({ presetId: "mine", modelPresetId: "mine-m", personaId: "mine-p", loreBookPage: 1 }),
        );
        loadSelection();
        expect(selection).toEqual({
            presetId: "mine",
            modelPresetId: "mine-m",
            personaId: "mine-p",
            loreBookPage: 1,
            characterId: null,
            chatOpen: false,
        });
        // A selection stored before the preset split names no model preset: it starts empty and the
        // views resolve it against the collection.
        sessionStorage.setItem(KEY, JSON.stringify({ presetId: "old", personaId: "old-p", loreBookPage: 0 }));
        loadSelection();
        expect(selection).toEqual({
            presetId: "old",
            modelPresetId: "",
            personaId: "old-p",
            loreBookPage: 0,
            characterId: null,
            chatOpen: false,
        });
    });

    it("falls back field by field on junk: not JSON, not an object, or wrong types", () => {
        for (const junk of ["not json", "[1]", "42", "null", '"text"']) {
            localStorage.setItem(KEY, junk);
            loadSelection();
            expect(selection, junk).toEqual(empty);
        }
        localStorage.setItem(KEY, JSON.stringify({ presetId: 5, modelPresetId: 7, personaId: 6, loreBookPage: "1" }));
        loadSelection();
        expect(selection).toEqual(empty);
        localStorage.setItem(KEY, JSON.stringify({ presetId: "ok", loreBookPage: -1 }));
        loadSelection();
        expect(selection).toEqual({
            presetId: "ok",
            modelPresetId: "",
            personaId: "",
            loreBookPage: 0,
            characterId: null,
            chatOpen: false,
        });
        localStorage.setItem(KEY, JSON.stringify({ presetId: "ok", personaId: "ok-p", loreBookPage: 1.5 }));
        loadSelection();
        expect(selection).toEqual({
            presetId: "ok",
            modelPresetId: "",
            personaId: "ok-p",
            loreBookPage: 0,
            characterId: null,
            chatOpen: false,
        });
        // A junk sessionStorage entry does not hide a good localStorage one.
        sessionStorage.setItem(KEY, "[]");
        localStorage.setItem(KEY, JSON.stringify({ presetId: "good", personaId: "good-p", loreBookPage: 3 }));
        loadSelection();
        expect(selection).toEqual({
            presetId: "good",
            modelPresetId: "",
            personaId: "good-p",
            loreBookPage: 3,
            characterId: null,
            chatOpen: false,
        });
    });

    it("starts empty when storage throws on access", () => {
        withThrowingStorages(() => {
            expect(() => loadSelection()).not.toThrow();
            expect(selection).toEqual(empty);
        });
    });
});

describe("selectPreset, selectModelPreset, selectPersona, and selectLoreBookPage", () => {
    it("preserves nonnegative integer lorebook pages and persists 0 for negative, fractional, or NaN pages", () => {
        for (const [page, expected] of [
            [3, 3],
            [0, 0],
            [-1, 0],
            [1.5, 0],
            [NaN, 0],
        ] as const) {
            selectLoreBookPage(7);
            selectLoreBookPage(page);

            expect(selection.loreBookPage, String(page)).toBe(expected);
            expect(stored(sessionStorage).loreBookPage, String(page)).toBe(expected);
            expect(stored(localStorage).loreBookPage, String(page)).toBe(expected);
        }
    });

    it("write the whole selection to both storages on every change, and nothing for an unchanged value", () => {
        selectPreset("p1");
        expect(stored(sessionStorage)).toEqual({ presetId: "p1", modelPresetId: "", personaId: "", loreBookPage: 0 });
        expect(stored(localStorage)).toEqual({ presetId: "p1", modelPresetId: "", personaId: "", loreBookPage: 0 });

        // The model preset is selected independently of the prompt preset.
        selectModelPreset("m1");
        expect(stored(sessionStorage)).toEqual({ presetId: "p1", modelPresetId: "m1", personaId: "", loreBookPage: 0 });
        expect(selection.presetId).toBe("p1");

        selectPersona("u1");
        expect(stored(sessionStorage)).toEqual({
            presetId: "p1",
            modelPresetId: "m1",
            personaId: "u1",
            loreBookPage: 0,
        });
        expect(stored(localStorage)).toEqual({ presetId: "p1", modelPresetId: "m1", personaId: "u1", loreBookPage: 0 });

        selectLoreBookPage(2);
        expect(stored(sessionStorage)).toEqual({
            presetId: "p1",
            modelPresetId: "m1",
            personaId: "u1",
            loreBookPage: 2,
        });
        expect(stored(localStorage)).toEqual({ presetId: "p1", modelPresetId: "m1", personaId: "u1", loreBookPage: 2 });

        // The same choice again writes nothing.
        sessionStorage.clear();
        localStorage.clear();
        selectPreset("p1");
        selectPersona("u1");
        selectLoreBookPage(2);
        expect(sessionStorage.getItem(KEY)).toBeNull();
        expect(localStorage.getItem(KEY)).toBeNull();
    });

    it("keep the in-memory selection when storage throws on write", () => {
        withThrowingStorages(() => {
            expect(() => selectPreset("p2")).not.toThrow();
            expect(() => selectModelPreset("m2")).not.toThrow();
            expect(() => selectPersona("u2")).not.toThrow();
            expect(() => selectLoreBookPage(1)).not.toThrow();
            expect(selection).toEqual({
                presetId: "p2",
                modelPresetId: "m2",
                personaId: "u2",
                loreBookPage: 1,
                characterId: null,
                chatOpen: false,
            });
        });
    });

    it("keep the in-memory selection when the storage object itself is unavailable", () => {
        const descriptor = Object.getOwnPropertyDescriptor(window, "sessionStorage");
        Object.defineProperty(window, "sessionStorage", {
            configurable: true,
            get() {
                throw new Error("SecurityError");
            },
        });
        try {
            expect(() => selectPreset("p3")).not.toThrow();
            expect(selection.presetId).toBe("p3");
            // The other storage still got the value.
            expect(stored(localStorage)).toEqual({ presetId: "p3", modelPresetId: "", personaId: "", loreBookPage: 0 });
            expect(() => loadSelection()).not.toThrow();
            expect(selection.presetId).toBe("p3");
        } finally {
            if (descriptor) {
                Object.defineProperty(window, "sessionStorage", descriptor);
            }
        }
    });
});

describe("persistSelection", () => {
    it("stores a selection for the next load in both storages without applying it here", () => {
        selectPreset("live");
        selectPersona("live-p");
        persistSelection({ presetId: "imported", modelPresetId: "imported-m", personaId: "imported-p" });
        const expected = {
            presetId: "imported",
            modelPresetId: "imported-m",
            personaId: "imported-p",
            loreBookPage: 0,
        };
        expect(stored(sessionStorage)).toEqual(expected);
        expect(stored(localStorage)).toEqual(expected);
        // The live selection is untouched until the reload that follows reads the stored one.
        expect(selection).toEqual({ ...empty, presetId: "live", personaId: "live-p" });
        loadSelection();
        expect(selection).toEqual({ ...empty, ...expected });
    });

    it("survives storages that throw", () => {
        withThrowingStorages(() => {
            expect(() =>
                persistSelection({ presetId: "imported", modelPresetId: "imported-m", personaId: "imported-p" }),
            ).not.toThrow();
        });
    });
});

describe("a character in the trash", () => {
    const active = { chaId: "active", type: "character", name: "Active" };
    const restored = { chaId: "binned", type: "character", name: "Binned" };
    const trashed = { ...restored, trashTime: 1_700_000_000_000 };

    let characters: typeof import("../../characters");
    let chats: typeof import("../chatStore.svelte");
    let records: typeof import("../records.svelte");
    let fixture: typeof import("./installFlatDatabase");

    // Loaded here so that the tests above run without the character and chat modules.
    beforeAll(async () => {
        characters = await import("../../characters");
        chats = await import("../chatStore.svelte");
        records = await import("../records.svelte");
        fixture = await import("./installFlatDatabase");
    }, 60_000);

    beforeEach(() => {
        fixture.installFlatDatabaseWithChats({ characters: [{ ...active }, { ...trashed }] });
        selectCharacter("active");
    });

    afterEach(() => {
        selectCharacter(null);
        records.resetRecords();
    });

    it("cannot be selected until it is restored", () => {
        expect(selection.characterId).toBe("active");
        expect(canSelectCharacter("binned")).toBe(false);
        selectCharacter("binned");
        expect(selection.characterId).toBeNull();

        records.applyRawCharacter("binned", { ...restored });
        expect(canSelectCharacter("binned")).toBe(true);
        selectCharacter("binned");
        expect(selection.characterId).toBe("binned");
    });

    it("stops being the selected character when its record arrives trashed", () => {
        setChatOpen(true);
        records.applyRawCharacter("active", { ...active, trashTime: trashed.trashTime });
        expect(selection).toMatchObject({ characterId: null, chatOpen: false });
    });

    it("is not opened and gets no chat until it is restored", async () => {
        setChatOpen(true);
        await characters.changeChar("binned");
        expect(selection).toMatchObject({ characterId: "active", chatOpen: true });
        expect(chats.chatList("binned")).toEqual([]);

        records.applyRawCharacter("binned", { ...restored });
        await characters.changeChar("binned");
        expect(selection.characterId).toBe("binned");
        expect(chats.chatList("binned").map((chat) => chat.name)).toEqual(["Chat 1"]);
    });
});

describe("a focused text box with an edit it stores on change", () => {
    let fixture: typeof import("./installFlatDatabase");
    let records: typeof import("../records.svelte");
    let views: typeof import("../settingsViews.svelte");

    beforeAll(async () => {
        fixture = await import("./installFlatDatabase");
        records = await import("../records.svelte");
        views = await import("../settingsViews.svelte");
    }, 60_000);

    beforeEach(() => {
        fixture.installFlatDatabase({
            botPresets: ["a", "b"].map((id) => ({ id, name: id })),
            characters: ["a", "b"].map((chaId) => ({ chaId, type: "character", name: chaId })),
        });
        selectPreset("a");
        selectCharacter("a");
    });

    afterEach(() => {
        selectCharacter(null);
        records.resetRecords();
        document.body.replaceChildren();
    });

    /** Edits a box and records what was selected when it stored the edit. */
    function editBox(selected: () => string | null) {
        const box = document.body.appendChild(document.createElement("textarea"));
        const storedFor: (string | null)[] = [];
        box.addEventListener("change", () => storedFor.push(selected()));
        typeWithPendingChange(box, "typed");
        return { box, storedFor };
    }

    it.each([
        ["preset", () => selection.presetId, selectPreset],
        ["character", () => selection.characterId, selectCharacter],
    ] as const)("stores it before the %s switches, and keeps the focus when it stays", (_, selected, select) => {
        const { box, storedFor } = editBox(selected);
        select("b");
        expect(selected()).toBe("b");
        expect(storedFor).toEqual(["a"]);
        expect(document.activeElement).toBe(box);
    });

    it("does not store it for the first preset when the selected one is gone", () => {
        const { storedFor } = editBox(() => views.editedPreset.id);
        records.applyRaw("presets", [{ id: "b", name: "b" }]);
        views.reconcileSelection();
        expect(selection.presetId).toBe("b");
        expect(storedFor).toEqual([]);
    });
});
