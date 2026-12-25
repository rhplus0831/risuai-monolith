// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import postcss, { type ChildNode } from "postcss";
import cssSelectorParser from "postcss-selector-parser";
import { flushSync, mount, unmount, type ComponentProps } from "svelte";
import { compile } from "tailwindcss";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/process/serverCommands", async () =>
    (await import("src/ts/process/tests/serverCommandsMock")).createServerCommandsMock(),
);
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock(),
);

import { changeColorScheme, colorSchemeList, colorSchemePresets } from "src/ts/gui/colorscheme";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { selectChat } from "src/ts/storage/chatStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { createSimpleCharacter } from "src/ts/stores.svelte";
import Chat from "./Chat.svelte";

// Whether a message can be read, for every chat theme with every color scheme and both built-in text color settings.
// The row is the real one, and its colors come from `src/styles.css` as Tailwind compiles it for the row's classes
// and from the variables the appliers set. happy-dom knows neither layers nor nesting, so `Cascade` resolves them.

/** The contrast text needs (WCAG AA). */
const READABLE = 4.5;

type Color = [red: number, green: number, blue: number, alpha: number];

interface Rule {
    selector: string;
    /** Each `:not()` around a whole path, which happy-dom misreads. */
    except: string[];
    weight: number;
    layer: string;
    declarations: Map<string, string>;
}

const over = ([red, green, blue, alpha]: Color, below: Color): Color => [
    red * alpha + below[0] * (1 - alpha),
    green * alpha + below[1] * (1 - alpha),
    blue * alpha + below[2] * (1 - alpha),
    1,
];

function luminance(color: Color) {
    const [red, green, blue] = color.map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastOn(surface: Color, text: Color) {
    const [dark, light] = [luminance(over(text, surface)), luminance(surface)].sort((a, b) => a - b);
    return (light + 0.05) / (dark + 0.05);
}

const splitList = (list: string) => list.split(/,(?![^(]*\))/).map((part) => part.trim());

function parseColor(source: string): Color {
    const value = source.trim().toLowerCase();
    if (value === "transparent") return [0, 0, 0, 0];
    if (value === "white") return [255, 255, 255, 1];
    if (value === "black") return [0, 0, 0, 1];
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value)?.[1].replace(/^(.)(.)(.)$/, "$1$1$2$2$3$3");
    if (hex) return [...[0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)), 1] as Color;
    const mix = /^color-mix\(in srgb, (.*)\)$/.exec(value);
    if (mix) {
        const parts = splitList(mix[1]).map((part) => /^(.*?)(?:\s+([\d.]+)%)?$/.exec(part)!);
        const share = parts[0][2] ? +parts[0][2] / 100 : 1 - +parts[1][2] / 100;
        const [a, b] = parts.map((part) => parseColor(part[1]));
        const alpha = a[3] * share + b[3] * (1 - share);
        const channel = (at: number) => (a[at] * a[3] * share + b[at] * b[3] * (1 - share)) / (alpha || 1);
        return [channel(0), channel(1), channel(2), alpha];
    }
    const numbers = [...value.matchAll(/([\d.]+)(%?)/g)].map(([, number, percent]) => +number / (percent ? 100 : 1));
    if (/^rgba?\(/.test(value)) return [numbers[0], numbers[1], numbers[2], numbers[3] ?? 1];
    if (!value.startsWith("oklch(")) throw new Error(`unknown color ${source}`);
    const [lightness, chroma, hue] = numbers;
    const a = chroma * Math.cos((hue * Math.PI) / 180);
    const b = chroma * Math.sin((hue * Math.PI) / 180);
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const channels = [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ].map((channel) => {
        const linear = Math.min(1, Math.max(0, channel));
        return 255 * (linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055);
    });
    return [...channels, 1] as Color;
}

/** `:where()` weighs nothing, and happy-dom misreads one with a path in it: the plain selectors it stands for. */
function plainSelectors(selector: string): string[] {
    const where = /:where\(((?:[^()]|\([^()]*\))*)\)/.exec(selector);
    if (!where) return [selector];
    return splitList(where[1]).flatMap((part) => plainSelectors(selector.replace(where[0], () => part)));
}

function weigh(selector: string) {
    let weight = 0;
    cssSelectorParser((root) => {
        root.walkPseudos((pseudo) => {
            if (pseudo.value === ":where") pseudo.remove();
        });
        root.walk((node) => {
            if (node.type === "id") weight += 10_000;
            else if (node.type === "class" || node.type === "attribute") weight += 100;
            else if (node.type === "pseudo" && node.value !== ":not" && node.value !== ":is") weight += 100;
            else if (node.type === "tag") weight += 1;
        });
    }).processSync(selector);
    return weight;
}

/** The sheet's rules for colors, the strongest first. */
function readRules(css: string): Rule[] {
    const layers: string[] = [];
    const rules: Rule[] = [];
    const read = (nodes: ChildNode[], parents: string[], layer: string) => {
        for (const node of nodes) {
            if (node.type === "atrule" && node.name === "layer") {
                for (const name of splitList(node.params)) if (!layers.includes(name)) layers.push(name);
                read(node.nodes ?? [], parents, node.params);
            }
            if (node.type !== "rule") continue;
            const selectors = parents.flatMap((parent) =>
                node.selectors.map((own) =>
                    own.includes("&") ? own.replaceAll("&", parent) : `${parent} ${own}`.trim(),
                ),
            );
            const declarations = new Map<string, string>();
            for (const child of node.nodes) {
                if (
                    child.type === "decl" &&
                    /^(?:--.*|color|background-(?:color|image)|opacity|filter)$/.test(child.prop)
                )
                    declarations.set(child.prop, child.value);
            }
            for (const full of declarations.size > 0 ? selectors : []) {
                if (/::|:host|-moz-|-webkit-/.test(full)) continue;
                // The typography plugin's opt-out class, which no row carries.
                const selector = full.replaceAll(':not(:where([class~="not-prose"], [class~="not-prose"] *))', "");
                for (const plain of plainSelectors(selector)) {
                    const except = [...plain.matchAll(/:not\(([^()]* [^()]*)\)/g)];
                    rules.push({
                        selector: except.reduce((rest, not) => rest.replace(not[0], ""), plain),
                        except: except.map((not) => not[1]),
                        weight: weigh(selector),
                        layer,
                        declarations,
                    });
                }
            }
            read(node.nodes, selectors, layer);
        }
    };
    read(postcss.parse(css).nodes, [""], "");
    const rank = (rule: Rule) => (rule.layer === "" ? layers.length : layers.indexOf(rule.layer));
    // The sort is stable, so of two equal rules the later one has to come first.
    return rules.reverse().sort((a, b) => rank(b) - rank(a) || b.weight - a.weight);
}

class Cascade {
    #rules: Rule[];
    #matching = new Map<Element, Rule[]>();

    constructor(rules: Rule[]) {
        this.#rules = rules;
    }

    #declared(element: Element, property: string) {
        const inline = (element as HTMLElement).style.getPropertyValue(property);
        if (inline) return inline;
        let matching = this.#matching.get(element);
        if (!matching) {
            matching = this.#rules.filter(
                (rule) => element.matches(rule.selector) && !rule.except.some((path) => element.matches(path)),
            );
            this.#matching.set(element, matching);
        }
        return matching.find((rule) => rule.declarations.has(property))?.declarations.get(property);
    }

    #substitute(element: Element, value: string): string | undefined {
        const start = value.indexOf("var(");
        if (start === -1) return value;
        let end = start + 4;
        for (let depth = 1; depth > 0; end++) depth += value[end] === "(" ? 1 : value[end] === ")" ? -1 : 0;
        const [, name, fallback] = /^\s*(--[\w-]+)\s*(?:,(.*))?$/s.exec(value.slice(start + 4, end - 1))!;
        const found = this.value(element, name) ?? (fallback && this.#substitute(element, fallback));
        if (found === undefined) return undefined;
        return this.#substitute(element, value.slice(0, start) + found + value.slice(end));
    }

    value(element: Element, property: string): string | undefined {
        const inherits = property === "color" || property.startsWith("--");
        for (let at: Element | null = element; at; at = inherits ? at.parentElement : null) {
            const declared = this.#declared(at, property);
            if (declared === undefined) continue;
            const value = this.#substitute(at, declared)?.trim();
            if (property !== "color") return value;
            if (value && !/^(?:inherit|currentcolor)$/i.test(value)) return value;
        }
        return undefined;
    }

    /** Every color that can lie behind `element`'s text: both ends of a gradient. */
    surfaces(element: Element | null): Color[] {
        if (!element) return [[255, 255, 255, 1]];
        const own = this.#declared(element, "background-image")?.includes("gradient")
            ? ["--tw-gradient-from", "--tw-gradient-to"].map((end) => this.value(element, end)!)
            : [this.value(element, "background-color") ?? "transparent"];
        const below = this.surfaces(element.parentElement);
        return own.flatMap((color) => below.map((surface) => over(parseColor(color), surface)));
    }

    /** How much of an element's color its own opacity and the ones around it leave. */
    strength(element: Element | null): number {
        if (!element) return 1;
        const value = this.value(element, "opacity") ?? "1";
        const own = parseFloat(value) / (value.endsWith("%") ? 100 : 1);
        const filter = /opacity\(([\d.]+)\)/.exec(this.value(element, "filter") ?? "");
        return own * (filter ? +filter[1] : 1) * this.strength(element.parentElement);
    }
}

const require = createRequire(import.meta.url);
const stylesPath = path.resolve("src/styles.css");
const compiler = await compile(readFileSync(stylesPath, "utf8"), {
    base: path.dirname(stylesPath),
    loadStylesheet: async (id, base) => {
        const file = require.resolve(`${id}/index.css`);
        return { path: file, base, content: readFileSync(file, "utf8") };
    },
    loadModule: async (id, base) => ({ path: id, base, module: require(id) }),
});

const ref = { chaId: "owner", chatId: "chat" };
const message = [
    "Plain *italic* **bold** ***both*** \"double\" 'single' `code` [link](https://example.com)",
    "# heading",
    "1. item",
    "> quoted",
    "```\nfenced\n```",
    "<details><summary>summary</summary>inside</details>",
    "{{comment::comment}}",
    "{{button::press::trigger}}",
    "{{file::file::}}",
    '<div class="x-risu-tool-call">tool</div>',
].join("\n\n");

let target: HTMLElement;
let instance: ReturnType<typeof mount> | undefined;

beforeEach(() => {
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: ref.chaId,
                type: "character",
                name: "Owner",
                image: "",
                firstMessage: "Hello",
                customscript: [],
                emotionImages: [],
                additionalAssets: [],
                triggerscript: [],
                chats: [
                    {
                        id: ref.chatId,
                        name: "Chat",
                        note: "",
                        localLore: [],
                        message: [{ role: "char", chatId: "message", data: message, time: 1 }],
                    },
                ],
            },
        ],
        personas: [],
        translator: "",
        theme: "",
        textTheme: "standard",
        customCSS: "",
        customBackground: "",
        guiHTML: "<div><risutextbox></risutextbox><risubuttons></risubuttons></div>",
        zoomsize: 100,
        lineHeight: 1.25,
        iconsize: 100,
        useChatCopy: true,
        clickToEdit: true,
        requestInfoInsideChat: true,
    });
    selectChat(ref.chaId, ref.chatId);
    selectCharacter(ref.chaId);
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    target.remove();
    for (const name of document.documentElement.getAttributeNames()) document.documentElement.removeAttribute(name);
});

/** Mounts the message's row in `theme`, inside what the transcript or the bookmark list puts around it. */
async function render(theme: string, place: "transcript" | "bookmarks" = "transcript") {
    settings.ui.theme = theme;
    target.innerHTML =
        place === "bookmarks"
            ? '<div class="bg-darkbg"></div>'
            : `<div class="default-chat-screen${theme === "metatron" ? " metatron-chat-theme" : ""}">` +
              '<div class="chat-message-container"></div></div>';
    instance = mount(Chat, {
        target: target.querySelector("div:empty")!,
        props: {
            chatRef: ref,
            ...(place === "bookmarks" ? { bookmarkMessageId: "message" } : { messageId: "message" }),
            message,
            idx: 0,
            role: "char",
            name: "Sender",
            img: "",
            character: createSimpleCharacter(characterList()[0]),
            isLastMemory: false,
            candidateCarrier: true,
            candidateCount: 3,
            messageGenerationInfo: { model: "gpt4o" },
        } as ComponentProps<typeof Chat>,
    });
    flushSync();
    await instance.whenRendered();
    flushSync();
}

interface Reading {
    text: string;
    color: string;
    surface: Color;
    contrast: number;
    /** The row's own small print around the message: times, counters, button texts. */
    label: boolean;
}

let sheet = { css: "", rules: [] as Rule[] };
/** One cascade per state of the page's classes and attributes, so its rules are matched once for all schemes. */
const cascades = new Map<string, { row: Element; cascade: Cascade }>();
function readStyles(row: Element) {
    const elements = [document.documentElement, ...document.querySelectorAll("body [class]")];
    const css = compiler.build([...new Set(elements.flatMap((element) => [...element.classList]))]);
    if (css !== sheet.css) sheet = { css, rules: readRules(css) };
    const state = elements
        .map((element) => element.className + element.getAttributeNames().filter((name) => name !== "style"))
        .join();
    let held = cascades.get(state);
    if (held?.row !== row) cascades.set(state, (held = { row, cascade: new Cascade(sheet.rules) }));
    return held.cascade;
}

/** Every text of the row as it shows now, on the surface it is hardest to read on. */
function readRow(): Reading[] {
    const row = target.querySelector(".risu-chat")!;
    const cascade = readStyles(row);
    const texts: { text: string; element: Element }[] = [];
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
        const text = walker.currentNode.textContent!.trim();
        if (text) texts.push({ text, element: walker.currentNode.parentElement! });
    }
    return texts.map(({ text, element }) => {
        const color = cascade.value(element, "color")!;
        const [red, green, blue, alpha] = parseColor(color);
        const shown: Color = [red, green, blue, alpha * cascade.strength(element)];
        const [hardest] = cascade
            .surfaces(element)
            .map((surface) => ({ surface, contrast: contrastOn(surface, shown) }))
            .sort((a, b) => a.contrast - b.contrast);
        return { text, color, ...hardest, label: !element.closest(".chattext") && text !== "Sender" };
    });
}

const lightSchemes = colorSchemeList.filter((name) => colorSchemePresets[name].type === "light");

/** What cannot be read in the mounted row, over `schemes` and both built-in text color settings. */
function unreadable(schemes: readonly string[]) {
    const failures: string[] = [];
    for (const textTheme of ["standard", "highcontrast"]) {
        settings.ui.textTheme = textTheme;
        for (const scheme of schemes) {
            changeColorScheme(scheme);
            flushSync();
            const texts = readRow();
            expect(texts.map(({ text }) => text)).toEqual(
                expect.arrayContaining(["Plain", "“double”", "fenced", "tool"]),
            );
            for (const { text, contrast, label, color } of texts) {
                if (contrast < READABLE && !label)
                    failures.push(`${scheme}, ${textTheme}: ${text} ${color} ${contrast.toFixed(2)}`);
            }
        }
    }
    return failures;
}

it.each([
    ["on the page of Standard Risu", "", "transcript"],
    ["on the page of Custom HTML", "customHTML", "transcript"],
    ["in the bookmark list", "", "bookmarks"],
] as const)("reads the message %s under every light color scheme", async (_name, theme, place) => {
    await render(theme, place);
    expect(unreadable(lightSchemes)).toEqual([]);
});
