import { IDBDatabase, IDBFactory } from "fake-indexeddb";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./globalApi.svelte", async () => (await import("./tests/globalApiMock")).createGlobalApiMock());
vi.mock("./stores.svelte", async () => (await import("./tests/storesMock")).createStoresMock());
vi.mock("./alert", async () => (await import("./tests/alertMock")).createAlertMock());

let util: typeof import("./util");
let records: typeof import("./storage/records.svelte");
let selection: typeof import("./storage/selection.svelte");

beforeAll(async () => {
    await import("./storage/database.svelte");
    util = await import("./util");
    records = await import("./storage/records.svelte");
    selection = await import("./storage/selection.svelte");
});

beforeEach(() => {
    records.initializeRecords({ ui: { allowAllExtentionFiles: false } });
});

afterEach(() => {
    document.body.replaceChildren();
    records.resetRecords();
});

it("closes each key store connection after reads and writes, including failed transactions", async ({
    onTestFinished,
}) => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const { getKeypairStore, saveKeypairStore } = await import("./util/keypair");
    const closed = vi.spyOn(IDBDatabase.prototype, "close");
    onTestFinished(() => {
        closed.mockRestore();
        vi.unstubAllGlobals();
    });

    expect(await getKeypairStore("node")).toBeNull();
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    await saveKeypairStore("node", pair);
    expect((await getKeypairStore("node"))?.privateKey.extractable).toBe(false);
    await expect(getKeypairStore("missing")).rejects.toThrow();
    expect(closed).toHaveBeenCalledTimes(4);
});

function pickerInput() {
    const input = document.body.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    return input!;
}

describe("getNodetextToSentence", () => {
    it("consumes only the Markdown linefeed already represented by a br", () => {
        const paragraph = document.createElement("p");
        for (const [html, expected] of [
            ["a<br>\nb", "a\nb"],
            ["a<br>b", "a\nb"],
            ["a<br>\n\nb", "a\n\nb"],
            ["a<br>\n<br>\nb", "a\n\nb"],
        ]) {
            paragraph.innerHTML = html;
            expect(util.getNodetextToSentence(paragraph), JSON.stringify(html)).toBe(expected);
        }
    });
});

describe("replacePlaceholders", () => {
    it("inserts dollar sequences in character and persona names literally", () => {
        const character = "Alice $1 $& $` $' $$";
        const persona = "Bob $1 $& $` $' $$";
        records.initializeRecords({ personas: [{ id: "persona", name: persona }] });

        expect(util.replacePlaceholders("{{char}} and <USER>", character)).toBe(`${character} and ${persona}`);
    });

    it("uses the supplied name for every char marker, falling back to the selected name or an empty string", () => {
        records.initializeRecords({ characters: [{ chaId: "selected", type: "character", name: "Selected" }] });
        selection.selectCharacter("selected");
        const message = "{{char}} / {{CHAR}} / {{cHaR}} / <char> / <CHAR> / <cHaR>";

        expect(util.replacePlaceholders(message, "Passed")).toBe("Passed / Passed / Passed / Passed / Passed / Passed");
        expect(util.replacePlaceholders(message)).toBe(
            "Selected / Selected / Selected / Selected / Selected / Selected",
        );
        expect(util.replacePlaceholders(message, "")).toBe(" /  /  /  /  / ");

        selection.selectCharacter(null);
        expect(util.replacePlaceholders(message, "Passed")).toBe("Passed / Passed / Passed / Passed / Passed / Passed");
        expect(util.replacePlaceholders(message)).toBe(" /  /  /  /  / ");
    });
});

describe("replaceAsync", () => {
    it("replaces every match regardless of the global regexp's lastIndex", async () => {
        const regexp = /a/g;
        for (const lastIndex of [0, 1, 2, 10]) {
            regexp.lastIndex = lastIndex;
            await expect(util.replaceAsync("aa", regexp, async () => "X")).resolves.toBe("XX");
        }
    });
});

describe("selectFileByDom", () => {
    it("resolves an empty array and removes the input when the picker is cancelled", async () => {
        const result = util.selectFileByDom(["txt"]);
        const input = pickerInput();
        input.dispatchEvent(new Event("cancel"));

        await expect(result).resolves.toEqual([]);
        expect(document.body.contains(input)).toBe(false);
    });

    it("forwards the changed files and removes the input for empty and populated selections", async () => {
        const file = new File(["picked"], "picked.txt", { type: "text/plain" });
        for (const files of [[], [file]]) {
            const result = util.selectFileByDom(["txt"]);
            const input = pickerInput();
            Object.defineProperty(input, "files", { value: files });
            input.dispatchEvent(new Event("change"));

            await expect(result).resolves.toEqual(files);
            expect(document.body.contains(input)).toBe(false);
        }
    });

    it("normalizes extensions, rejects extensionless and dotfile names, calls onRefused, and hides off-screen", async () => {
        const refused: string[] = [];
        const result = util.selectFileByDom([".JSON", "txt"], "multiple", (file) => refused.push(file.name));
        const input = pickerInput();

        expect(input.accept).toBe(".json,.txt");
        expect(input.tabIndex).toBe(-1);
        expect(input.style.display).not.toBe("none");
        expect(input.style.position).toBe("fixed");
        expect(input.style.left).toBe("-9999px");

        const accepted = new File(["{}"], "data.JSON", { type: "application/json" });
        const extensionless = new File(["x"], "json", { type: "text/plain" });
        const dotfile = new File(["x"], ".txt", { type: "text/plain" });
        Object.defineProperty(input, "files", { value: [accepted, extensionless, dotfile] });
        input.dispatchEvent(new Event("change"));

        await expect(result).resolves.toEqual([accepted]);
        expect(refused).toEqual(["json", ".txt"]);
        expect(document.body.contains(input)).toBe(false);
    });
});

describe("selectSingleFile", () => {
    it("resolves null on cancel or an empty eligible selection", async () => {
        const ineligible = new File(["ignored"], "ignored.png", { type: "image/png" });
        for (const [event, files] of [
            ["cancel", []],
            ["change", []],
            ["change", [ineligible]],
        ] as const) {
            const result = util.selectSingleFile(["txt"]);
            const input = pickerInput();
            Object.defineProperty(input, "files", { value: files });
            input.dispatchEvent(new Event(event));

            await expect(result).resolves.toBeNull();
            input.remove();
        }
    });
});

describe("multilang string codec", () => {
    it("preserves an empty section before a following language section", () => {
        expect(util.parseMultilangString("\n# `ko`\n\n# `ja`\nHello")).toEqual({
            ko: "",
            ja: "Hello",
            xx: "",
        });
        expect(util.parseMultilangString("# `ko`\n\n# `ja`\nHello")).toEqual({
            ko: "",
            ja: "Hello",
            xx: "",
        });
    });

    it("round-trips a non-empty preamble alongside tagged language sections without duplicating xx", () => {
        const encoded = util.encodeMultilangString({ xx: "Intro", en: "X" });
        expect(encoded).toBe("Intro\n# `en`\nX");
        expect(util.parseMultilangString(encoded)).toEqual({
            xx: "Intro",
            en: "X",
        });
    });

    it("omits empty sections during encoding and returns empty string when all sections are empty", () => {
        expect(util.encodeMultilangString({ en: "" })).toBe("");
        expect(util.encodeMultilangString({ xx: "", en: "" })).toBe("");
        expect(util.encodeMultilangString({ xx: "", en: "Hello", ko: "" })).toBe("\n# `en`\nHello");
    });

    it("ignores prototype-pollution keys and handles missing or non-string input safely", () => {
        const malicious = "Intro\n# `__proto__`\npolluted\n# `constructor`\nbad\n# `prototype`\nstillbad\n# `en`\nSafe";
        const parsed = util.parseMultilangString(malicious);

        expect(Object.hasOwn(parsed, "__proto__")).toBe(false);
        expect(Object.hasOwn(parsed, "constructor")).toBe(false);
        expect(Object.hasOwn(parsed, "prototype")).toBe(false);
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(parsed).toEqual({ en: "Safe", xx: "Intro" });

        expect(util.parseMultilangString(undefined as unknown as string)).toEqual({ xx: "" });
        expect(util.parseMultilangString(5 as unknown as string)).toEqual({ xx: "" });
    });
});
