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
import { noteTranslationFrame } from "src/ts/translator/translationRuns.svelte";
import Chat from "./Chat.svelte";

// Whether a message can be read, for every chat theme with every color scheme and both built-in text color settings.
// The row is the real one, and its colors come from `src/styles.css` as Tailwind compiles it for the row's classes
// and from the variables the appliers set. happy-dom knows neither layers nor nesting, so `Cascade` resolves them.

/** The contrast text needs (WCAG AA). */
const READABLE = 4.5;
/** From here on a color that people know from a dark color scheme stays as it is. */
const FAMILIAR = 4;

type Color = [red: number, green: number, blue: number, alpha: number];

interface Rule {
    selector: string;
    /** Each `:not()` around a whole path or a text with a parenthesis, which happy-dom misreads. */
    except: string[];
    weight: number;
    layer: string;
    important: boolean;
    declarations: Map<string, string>;
}

const colorProperty = /^(?:--.*|color|background-(?:color|image)|border-top|opacity|filter)$/;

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
    if (value === "transparent" || value === "none") return [0, 0, 0, 0];
    if (value === "white") return [255, 255, 255, 1];
    if (value === "black") return [0, 0, 0, 1];
    if (value === "ivory") return [255, 255, 240, 1];
    const [, digits, share = "ff"] = /^#([0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?$/.exec(value) ?? [];
    const hex = digits?.replace(/^(.)(.)(.)$/, "$1$1$2$2$3$3");
    if (hex) {
        const channels = [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16));
        return [...channels, parseInt(share, 16) / 255] as Color;
    }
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

const toHex = ([red, green, blue]: Color) =>
    `#${[red, green, blue].map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;

/** `:where()` weighs nothing, and happy-dom misreads one with a path in it: the plain selectors it stands for. */
function plainSelectors(selector: string): string[] {
    const where = /:where\(((?:[^()]|\([^()]*\))*)\)/.exec(selector);
    if (!where) return [selector];
    return splitList(where[1]).flatMap((part) => plainSelectors(selector.replace(where[0], () => part)));
}

/** A selector without the `:not()`s that happy-dom misreads, and what those leave out. */
function splitNots(selector: string) {
    const except: string[] = [];
    const rest = cssSelectorParser((root) => {
        root.walkPseudos((pseudo) => {
            const excluded = pseudo.nodes.join(",");
            if (pseudo.value !== ":not" || !/[ (]/.test(excluded)) return;
            except.push(...plainSelectors(excluded));
            pseudo.remove();
        });
    }).processSync(selector);
    return { rest, except };
}

function weigh(selector: string) {
    let weight = 0;
    cssSelectorParser((root) => {
        root.walkPseudos((pseudo) => {
            if (pseudo.value === ":where") pseudo.remove();
            // A list weighs as much as its strongest selector.
            const [, ...weaker] = [...pseudo.nodes].sort((a, b) => weigh(`${b}`) - weigh(`${a}`));
            for (const selector of weaker) selector.remove();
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
            // Tailwind writes a color mix twice: an opaque one, and for the browsers of today the real one in here.
            const isMix = node.type === "atrule" && node.name === "supports" && node.params.includes("in lab");
            const isHover = node.type === "atrule" && node.name === "media" && node.params === "(hover: hover)";
            if (node.type !== "rule" && !isMix && !isHover) continue;
            const selectors =
                node.type === "atrule"
                    ? parents
                    : parents.flatMap((parent) =>
                          node.selectors.map((own) =>
                              own.includes("&") ? own.replaceAll("&", parent) : `${parent} ${own}`.trim(),
                          ),
                      );
            for (const full of selectors) {
                if (/::|:host|-moz-|-webkit-/.test(full)) continue;
                // The typography plugin's opt-out class, which no row carries. A test points at an element with an attribute.
                const selector = full
                    .replaceAll(':not(:where([class~="not-prose"], [class~="not-prose"] *))', "")
                    .replace(/(?<!\\):hover/g, "[data-hovered]");
                const { rest, except } = splitNots(selector);
                for (const important of [true, false]) {
                    const declarations = new Map<string, string>();
                    for (const child of node.nodes ?? []) {
                        if (child.type === "decl" && !!child.important === important && colorProperty.test(child.prop))
                            declarations.set(child.prop, child.value);
                    }
                    for (const plain of declarations.size > 0 ? plainSelectors(rest) : []) {
                        rules.push({
                            selector: plain,
                            except,
                            weight: weigh(selector),
                            layer,
                            important,
                            declarations,
                        });
                    }
                }
            }
            read(node.nodes ?? [], selectors, layer);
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
        let matching = this.#matching.get(element);
        if (!matching) {
            matching = this.#rules.filter(
                (rule) => element.matches(rule.selector) && !rule.except.some((path) => element.matches(path)),
            );
            this.#matching.set(element, matching);
        }
        const strongest = (important: boolean) =>
            matching.find((rule) => rule.important === important && rule.declarations.has(property));
        const inline = (element as HTMLElement).style.getPropertyValue(property);
        return strongest(true)?.declarations.get(property) ?? (inline || strongest(false)?.declarations.get(property));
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
                supaMemory: true,
                chats: [
                    {
                        id: ref.chatId,
                        name: "Chat",
                        note: "",
                        localLore: [],
                        memoryMode: "structuredMemory",
                        message: [
                            {
                                role: "char",
                                chatId: "message",
                                data: message,
                                time: 1,
                                generationInfo: {
                                    memory: { state: "failed", customPrompt: true, error: "lost field" },
                                },
                            },
                        ],
                    },
                ],
            },
        ],
        personas: [],
        translator: "ko",
        translatorType: "llm",
        llmTranslationTarget: "message",
        theme: "",
        textTheme: "standard",
        customCSS: "",
        customBackground: "",
        guiHTML: "<div><risutextbox></risutextbox><risubuttons></risubuttons><risugeninfo></risugeninfo></div>",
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

/** Mounts the row of `text` in `theme`, inside what the transcript or the bookmark list puts around it. */
async function render(theme: string, place: "transcript" | "bookmarks" = "transcript", text = message) {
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
            message: text,
            idx: 0,
            role: "char",
            name: "Sender",
            img: "",
            character: createSimpleCharacter(characterList()[0]),
            isLastMemory: false,
            candidateCarrier: true,
            candidateCount: 3,
            messageGenerationInfo: {
                model: "gpt4o",
                usage: { inputTokens: 100, cacheReadTokens: 80, outputTokens: 1 },
            },
        } as ComponentProps<typeof Chat>,
    });
    flushSync();
    await instance.whenRendered();
    // What a row can grow around the message: a receipt's details and a translation that failed.
    target.querySelector<HTMLElement>("[data-memory-receipt] [aria-expanded]")?.click();
    const run = { runId: "run", characterId: ref.chaId, chatId: ref.chatId, messageId: "message", startedAt: 1, at: 1 };
    noteTranslationFrame({ state: "running", ...run });
    noteTranslationFrame({ state: "ended", ...run, outcome: "failed" });
    flushSync();
    if (text !== message) return;
    expect(readRow().map(({ text }) => text)).toEqual(expect.arrayContaining(["Plain", "“double”", "fenced", "tool"]));
}

interface Reading {
    text: string;
    color: string;
    surface: string;
    contrast: number;
    /** The row's own small print around the message: times, counters, button texts. */
    label: boolean;
}

let sheet = { css: "", rules: [] as Rule[] };
/** One cascade per state of the page's classes and attributes, so its rules are matched once for all schemes. */
const cascades = new Map<string, { row: Element; cascade: Cascade }>();
function readStyles(row: Element) {
    const elements = [document.documentElement, ...document.querySelectorAll("body [class]")];
    const css =
        compiler.build([...new Set(elements.flatMap((element) => [...element.classList]))]) +
        [...document.querySelectorAll("#customcss, .chattext style")].map((style) => style.textContent).join("");
    if (css !== sheet.css) sheet = { css, rules: readRules(css) };
    const state =
        css +
        elements
            .map((element) => element.className + element.getAttributeNames().filter((name) => name !== "style"))
            .join();
    let held = cascades.get(state);
    if (held?.row !== row) {
        // happy-dom goes on with what an element matched before an attribute around it changed, until the focus moves.
        const field = document.body.appendChild(document.createElement("input"));
        field.focus();
        field.remove();
        cascades.set(state, (held = { row, cascade: new Cascade(sheet.rules) }));
    }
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
    for (const element of row.querySelectorAll("textarea")) texts.push({ text: "edit box", element });
    return texts.map(({ text, element }) => {
        const color = cascade.value(element, "color")!;
        const [red, green, blue, alpha] = parseColor(color);
        const shown: Color = [red, green, blue, alpha * cascade.strength(element)];
        const [hardest] = cascade
            .surfaces(element)
            .map((surface) => ({ surface: toHex(surface), contrast: contrastOn(surface, shown) }))
            .sort((a, b) => a.contrast - b.contrast);
        return { text, color, ...hardest, label: !element.closest(".chattext, textarea") && text !== "Sender" };
    });
}

const lightSchemes = colorSchemeList.filter((name) => colorSchemePresets[name].type === "light");
const darkSchemes = colorSchemeList.filter((name) => colorSchemePresets[name].type === "dark");

/** What cannot be read in the mounted row, over `schemes` and both built-in text color settings. */
function unreadable(schemes: readonly string[], { labels, needed = READABLE }: { labels: boolean; needed?: number }) {
    const failures: string[] = [];
    for (const textTheme of ["standard", "highcontrast"]) {
        settings.ui.textTheme = textTheme;
        for (const scheme of schemes) {
            changeColorScheme(scheme);
            flushSync();
            for (const { text, contrast, label, color } of readRow()) {
                if (contrast < needed && (labels || !label))
                    failures.push(`${scheme}, ${textTheme}: ${text} ${color} ${contrast.toFixed(2)}`);
            }
        }
    }
    return failures;
}

/** Color and surface of the named texts as they show now. */
function look(...names: string[]) {
    const texts = readRow();
    return names.map((name) => {
        const { color, surface } = texts.find(({ text }) => text === name)!;
        return `${name}: ${color} on ${surface}`;
    });
}

it.each([
    ["on the page of Standard Risu", "", "transcript"],
    ["on the page of Custom HTML", "customHTML", "transcript"],
    ["in the bookmark list", "", "bookmarks"],
] as const)("reads the message %s under every color scheme", async (_name, theme, place) => {
    await render(theme, place);
    expect(unreadable(lightSchemes, { labels: false })).toEqual([]);
    expect(unreadable(darkSchemes, { labels: false, needed: FAMILIAR })).toEqual([]);
});

it("keeps the colors that can be read on the page, and changes only the others", async () => {
    await render("");
    const shown = (scheme: string) => {
        changeColorScheme(scheme);
        flushSync();
        return look("Plain", "italic", "“double”", "‘single’", "1/3").map((text) => text.replace(/ on .*/, ""));
    };
    const familiar = ["Plain: #fafafa", "italic: #8C8D93", "“double”: #FFB86C", "‘single’: #8BE9FD"];
    expect(shown("dark")).toEqual([...familiar, "1/3: #a3a3a3"]);
    // Not quite 4.5 there, but people know the tone.
    expect(shown("default")).toEqual([...familiar, "1/3: #64748b"]);
    const lightened = ["Plain: #fafafa", "italic: #a5a6ab", "“double”: #FFB86C", "‘single’: #8BE9FD", "1/3: #4d908e"];
    expect(shown("nature")).toEqual(lightened);
    // The page's own variable stays: dialogs, the OOC panel and the rich copy read it on other surfaces.
    expect(document.documentElement.style.getPropertyValue("--FontColorItalic")).toBe("#8C8D93");
    expect(shown("light").at(-1)).toBe("1/3: #64748b");
});

it.each(["default", "dark", "monokai-black", "lite"])(
    "shows the color that a plugin gives italics on the page under the color scheme %s",
    async (scheme) => {
        await render("");
        changeColorScheme(scheme);
        document.documentElement.style.setProperty("--FontColorItalic", "#ff00ff");
        flushSync();
        expect(look("italic")[0]).toContain("italic: #ff00ff");
    },
);

it.each([
    ["draws a background of its own", '<div class="bg-black"><risutextbox></risutextbox></div>'],
    ["colors the text itself", "<div><style>:root{--FontColorItalic:#8C8D93}</style><risutextbox></risutextbox></div>"],
])("leaves the text colors to a custom HTML theme that %s", async (_name, guiHTML) => {
    settings.ui.guiHTML = guiHTML;
    await render("customHTML");
    changeColorScheme("nature");
    flushSync();
    expect(look("italic")[0]).toContain("italic: #8C8D93");
});

const darkCard = "background-color: #121212; --FontColorStandard: #f8f8f2;";

it.each([
    ["in its GUI HTML", "customHTML", `style="${darkCard}"`, ""],
    ["around its GUI HTML", "customHTML", 'class="mine"', `.mine { ${darkCard} }`],
    ["as the page", "", "", `.default-chat-screen { ${darkCard} }`],
])("reads everything on the dark card that a person draws under a light color scheme (%s)", async (...own) => {
    const [, theme, attributes, customCSS] = own;
    settings.ui.guiHTML = `<div ${attributes}><risutextbox></risutextbox><risugeninfo></risugeninfo></div>`;
    settings.ui.customCSS = customCSS;
    await render(theme);
    changeColorScheme("light");
    flushSync();
    expect(look("Plain", "“double”")).toEqual(["Plain: #f8f8f2 on #121212", "“double”: #FFB86C on #121212"]);
    expect(readRow().filter(({ contrast }) => contrast < READABLE)).toEqual([]);
});

it("keeps the light page's colors while the GUI HTML of a theme that is not chosen has a dark card", async () => {
    settings.ui.guiHTML = `<div style="${darkCard}"><risutextbox></risutextbox></div>`;
    await render("");
    changeColorScheme("light");
    flushSync();
    const expected = ["Plain: #0f172a on #ffffff", "“double”: #9a3412 on #ffffff", "1/3: #64748b on #ffffff"];
    expect(look("Plain", "“double”", "1/3")).toEqual(expected);
});

it("reads the label of a message's button that is pointed at, under every color scheme", async () => {
    await render("");
    target.querySelector(".x-risu-button-default")!.setAttribute("data-hovered", "");
    expect(unreadable(lightSchemes, { labels: false })).toEqual([]);
    expect(unreadable(darkSchemes, { labels: false, needed: FAMILIAR })).toEqual([]);
    // A color that the label can be read on stays, and so does one that a person's CSS chose.
    for (const name of ["dark", "default"]) {
        changeColorScheme(name);
        flushSync();
        const { textcolor, borderc } = colorSchemePresets[name];
        expect(look("press")).toEqual([`press: ${textcolor} on ${borderc}`]);
    }
    for (const variable of ["--risu-theme-borderc", "--color-borderc"]) {
        settings.ui.customCSS = `:root { ${variable}: #123456 !important; }`;
        changeColorScheme("light");
        flushSync();
        expect(look("press")[0]).toContain("on #123456");
    }
    // Where the scheme's color stays, a plugin can change it.
    settings.ui.customCSS = "";
    changeColorScheme("default");
    document.documentElement.style.setProperty("--color-borderc", "#123456");
    flushSync();
    expect(look("press")[0]).toContain("on #123456");
});

it.each([
    ["custom CSS", "", "default"],
    ["custom CSS", "metatron", "light"],
    ["custom CSS", "mobilechat", "default"],
    ["a plugin", "", "default"],
    ["a plugin", "metatron", "default"],
])("gives the boxes in a message the colors that %s sets on the page ('%s', %s)", async (setter, theme, scheme) => {
    await render(theme);
    if (setter === "custom CSS") {
        settings.ui.customCSS = ":root { --color-textcolor: #ffee00; --color-darkbutton: #330033; }";
    }
    changeColorScheme(scheme);
    if (setter === "a plugin") {
        document.documentElement.style.setProperty("--color-textcolor", "#ffee00");
        document.documentElement.style.setProperty("--color-darkbutton", "#330033");
    }
    flushSync();
    expect(look("press")).toEqual(["press: #ffee00 on #330033"]);
});

const bubbles = [
    ["Mobile Chat", "mobilechat", "#f3f4f6"],
    ["CardBoard", "cardboard", "#e5e7eb"],
] as const;

it.each(bubbles)("reads everything on the light bubble of %s under every color scheme", async (_name, theme) => {
    await render(theme);
    expect(unreadable(colorSchemeList, { labels: true })).toEqual([]);

    target.querySelector<HTMLElement>(".chattext")!.click();
    flushSync();
    expect(readRow().map(({ text }) => text)).toContain("edit box");
    expect(unreadable(["default", "light"], { labels: true })).toEqual([]);
});

it.each(bubbles)("keeps the bubble of %s and the boxes inside a message in their colors", async (_n, theme, bubble) => {
    await render(theme);
    changeColorScheme("default");
    flushSync();
    const { darkbg, darkbutton, textcolor } = colorSchemePresets.default;
    expect(look("Plain", "comment", "tool", "press")).toEqual([
        `Plain: #0f172a on ${bubble}`,
        `comment: ${textcolor} on ${darkbg}`,
        `tool: ${textcolor} on ${darkbg}`,
        `press: ${textcolor} on ${darkbutton}`,
    ]);
});

it("keeps a person's own text colors on a light bubble", async () => {
    await render("mobilechat");
    settings.ui.textTheme = "custom";
    settings.ui.customTextTheme = {
        FontColorStandard: "#100000",
        FontColorItalic: "#100001",
        FontColorBold: "#100002",
        FontColorItalicBold: "#100003",
        FontColorQuote1: "#100004",
        FontColorQuote2: "#100005",
    };
    changeColorScheme("default");
    flushSync();
    expect(look("Plain", "italic", "bold", "both", "‘single’", "“double”")).toEqual([
        "Plain: #100000 on #f3f4f6",
        "italic: #100001 on #f3f4f6",
        "bold: #100002 on #f3f4f6",
        "both: #100003 on #f3f4f6",
        "‘single’: #100004 on #f3f4f6",
        "“double”: #100005 on #f3f4f6",
    ]);
});

it.each([
    [
        "colors the text through its variable",
        ":root { --FontColorStandard: #123456 !important; }",
        ["Plain: #123456 on #f3f4f6", "‘single’: #155e75 on #f3f4f6"],
    ],
    [
        "colors the text itself",
        ".chattext p { color: #123456; }",
        ["Plain: #123456 on #f3f4f6", "‘single’: #155e75 on #f3f4f6"],
    ],
    [
        "darkened the bubble",
        ".bg-gray-100 { background-color: #1f2937; }",
        ["Plain: #fafafa on #1f2937", "‘single’: #8BE9FD on #1f2937"],
    ],
    [
        "darkened the gray of the bubble",
        ":root { --color-gray-100: #1f2937; }",
        ["Plain: #fafafa on #1f2937", "‘single’: #8BE9FD on #1f2937"],
    ],
    [
        "narrowed the bubble",
        ".bg-gray-100 { max-width: 90%; } .risu-chat { background-color: #1f2937; }",
        ["Plain: #0f172a on #f3f4f6", "‘single’: #155e75 on #f3f4f6"],
    ],
    [
        "only has a comment on the bubble",
        "/* .bg-gray-100 { background-color: #1f2937; } */",
        ["Plain: #0f172a on #f3f4f6", "‘single’: #155e75 on #f3f4f6"],
    ],
])("keeps what custom CSS that %s made of a light bubble", async (_name, customCSS, expected) => {
    await render("mobilechat");
    settings.ui.customCSS = customCSS;
    changeColorScheme("default");
    flushSync();
    expect(look("Plain", "‘single’")).toEqual(expected);
});

/** Something a card draws in a message, with every kind of text in it. */
const drawn = (attributes: string, css = "") =>
    `${css && `<style>${css}</style>`}<div ${attributes}>\ndirect\n\n### heading\n\n` +
    `para **strong** *emph* "double" 'single' [link](https://example.com)\n\n> quoted\n\n</div>`;
const written = ["direct", "heading", "para", "strong", "emph", "“double”", "‘single’", "link", "quoted"];
const darkPanel = "background-color: #1e1e2e; color: #e0e0e0;";
/** What cannot be read of it. */
const faint = () =>
    readRow()
        .filter(({ text, contrast }) => written.includes(text) && contrast < READABLE)
        .map(({ text, color, surface }) => `${text}: ${color} on ${surface}`);

it.each(["", "metatron", "waifu", "mobilechat", "cardboard"])(
    "reads what a card writes on a dark panel under a light color scheme (theme '%s')",
    async (theme) => {
        await render(theme, "transcript", drawn(`style="${darkPanel}"`));
        changeColorScheme("light");
        flushSync();
        expect(look(...written)).toEqual(written.map((text) => `${text}: #e0e0e0 on #1e1e2e`));
    },
);

it.each(["", "metatron", "waifu", "mobilechat", "cardboard"])(
    "reads quotes and italics on a dark panel from a card's style sheet under a light color scheme (theme '%s')",
    async (theme) => {
        const css = `.status { ${darkPanel} } .status p { color: #d0d0d0; }`;
        await render(theme, "transcript", drawn('class="status"', css));
        changeColorScheme("light");
        flushSync();
        const shown = ["para", "emph", "“double”", "‘single’"];
        expect(look(...shown)).toEqual(shown.map((text) => `${text}: #d0d0d0 on #1e1e2e`));
    },
);

it.each([
    ["with a text color under a light color scheme", "", "light", `style="${darkPanel}"`, ""],
    ["from its style sheet on a light bubble", "mobilechat", "default", 'class="status"', `.status { ${darkPanel} }`],
])("reads the keys, captions and list numbers of a card's dark panel %s", async (_name, ...panel) => {
    const [theme, scheme, attributes, css] = panel;
    const list = "1. item <kbd>key</kbd>\n\n<figure><figcaption>caption</figcaption></figure>";
    await render(theme, "transcript", `<style>${css}</style><div ${attributes}>\n\n${list}\n\n</div>`);
    changeColorScheme(scheme);
    flushSync();
    const shown = ["item", "key", "caption"];
    expect(look(...shown)).toEqual(shown.map((text) => `${text}: #e0e0e0 on #1e1e2e`));
    // A list number has no text of its own to look at, only the color it is drawn in.
    const styles = readStyles(target.querySelector(".risu-chat")!);
    expect(styles.value(target.querySelector("li")!, "--tw-prose-counters")).toBe("currentColor");
});

const darkBox = drawn('style="background: #1e1e2e"');

it.each([
    ["a dark panel", darkBox],
    ["a dark panel in a light text color", `<div style="color: #cccccc">${darkBox}</div>`],
    ["a dark panel in a veil of white", `<div style="background-color: rgba(255, 255, 255, 0.1)">${darkBox}</div>`],
    ["a panel in the scheme's own color", drawn('style="background-color: var(--risu-theme-darkbg)"')],
    ["a dark panel with a text color", drawn(`style="${darkPanel}"`)],
    [
        "a veil of black with a text color",
        `<div style="color: #cccccc">${drawn('style="background: rgba(0, 0, 0, 0.9); color: #e0e0e0"')}</div>`,
    ],
    ["a dark panel from its style sheet with a text color", drawn('class="status"', `.status { ${darkPanel} }`)],
    ["a dark panel in one of a message's two languages", `<div class="x-risu-bilingual-translation">${darkBox}</div>`],
])("reads what a card writes on %s on a light bubble under a dark color scheme", async (_name, text) => {
    await render("mobilechat", "transcript", text);
    changeColorScheme("default");
    flushSync();
    expect(look(...written)).toHaveLength(written.length);
    expect(faint()).toEqual([]);
});

it.each([
    ["on the page of a light color scheme", "", "light"],
    ["on a light bubble under a dark color scheme", "mobilechat", "default"],
])("keeps the message's colors where a card draws nothing solid behind its text %s", async (_name, theme, scheme) => {
    const veils = ["transparent", "rgba(255, 255, 255, 0.1)", "rgba(255,255,255,0.1)"];
    // A light page stays light through a thin veil of any color. For a dark page such a veil is a dark panel.
    if (scheme === "light") veils.push("rgba(0, 0, 0, 0.2)", "rgba(99,102,241,0.15)");
    const backgrounds = ["background:", "background: ", "background-color:", "background-color: "].flatMap((property) =>
        veils.map((veil) => property + veil),
    );
    const panels = ["background:none", "background: none", ...backgrounds].flatMap((background) => [
        drawn(`style="${background}"`),
        drawn(`style="${background};color:#e0e0e0"`),
    ]);
    await render(theme, "transcript", panels.join("\n\n"));
    changeColorScheme(scheme);
    flushSync();
    const colors = readRow().flatMap(({ text, color }) => (text === "para" ? [color] : []));
    expect(colors).toEqual(panels.map(() => "#0f172a"));
});

const lightBox = drawn('style="background: #ffe4c4"');

it.each([
    ["a panel", `<div style="background: #fdf6e3; color: #333333">${lightBox}</div>`, "#333333"],
    [
        "a panel from the card's style sheet",
        `<style>.note { background-color: #fdf6e3; color: #333333; }</style><div class="note">${lightBox}</div>`,
        "#333333",
    ],
    ["a dark text color", `<div style="color: #333333">${lightBox}</div>`, "#333333"],
    ["a paragraph", 'para <span style="background: #ffe4c4">direct</span>', "#0f172a"],
])("lets a light box in %s keep the text color around it under a dark color scheme", async (_name, text, color) => {
    await render("mobilechat", "transcript", text);
    changeColorScheme("default");
    flushSync();
    expect(look("direct")).toEqual([`direct: ${color} on #ffe4c4`]);
    expect(faint()).toEqual([]);
});

it("keeps the tones of quotes in the two languages of a message and outside of what a card styles", async () => {
    const pair =
        '<div class="x-risu-bilingual-pair"><div class="x-risu-bilingual-translation">\n\n"double"\n\n</div></div>';
    await render("", "transcript", `'single' "double"\n\n${pair}`);
    changeColorScheme("light");
    flushSync();
    expect(
        readRow()
            .filter(({ text }) => /double|single/.test(text))
            .map(({ color }) => color),
    ).toEqual(["#155e75", "#9a3412", "#9a3412"]);
});

it.each([
    ["a custom text theme", "custom", ""],
    ["custom CSS", "standard", ":root { --FontColorQuote2: #cc00cc !important; }"],
])("keeps the color that %s gives quotes, also in what a card styles", async (_name, textTheme, customCSS) => {
    settings.ui.textTheme = textTheme;
    settings.ui.customCSS = customCSS;
    settings.ui.customTextTheme = {
        FontColorStandard: "#222222",
        FontColorItalic: "#222222",
        FontColorBold: "#222222",
        FontColorItalicBold: "#222222",
        FontColorQuote1: "#cc00cc",
        FontColorQuote2: "#cc00cc",
    };
    await render("", "transcript", drawn('class="status"', ".status { color: #333333; }"));
    changeColorScheme("light");
    flushSync();
    expect(look("“double”")).toEqual(["“double”: #cc00cc on #ffffff"]);
});

it("reads a dark panel on a light bubble beside the colors of a custom text theme", async () => {
    settings.ui.textTheme = "custom";
    settings.ui.customTextTheme = {
        FontColorStandard: "#a1a1ff",
        FontColorItalic: "#a2a2ff",
        FontColorBold: "#a3a3ff",
        FontColorItalicBold: "#a4a4ff",
        FontColorQuote1: "#a5a5ff",
        FontColorQuote2: "#a6a6ff",
    };
    await render("mobilechat", "transcript", drawn('style="background: #1e1e2e"'));
    changeColorScheme("default");
    flushSync();
    const own = ["para: #a1a1ff", "emph: #a2a2ff", "strong: #a3a3ff", "‘single’: #a5a5ff", "“double”: #a6a6ff"];
    expect(look("para", "emph", "strong", "‘single’", "“double”")).toEqual(own.map((text) => `${text} on #1e1e2e`));
    expect(faint()).toEqual([]);
});

/** The line above a card of the Metatron theme. */
function cardBorder() {
    const row = target.querySelector(".risu-chat")!;
    return readStyles(row).value(row.parentElement!, "border-top");
}

it("reads everything on the cards of the Metatron theme under every light color scheme", async () => {
    await render("metatron");
    expect(unreadable(lightSchemes, { labels: true })).toEqual([]);
    for (const name of lightSchemes) {
        changeColorScheme(name);
        flushSync();
        const { darkbg, darkBorderc } = colorSchemePresets[name];
        expect([look("Plain"), cardBorder()]).toEqual([[`Plain: #0f172a on ${darkbg}`], `1px solid ${darkBorderc}`]);
    }

    target.querySelector<HTMLElement>(".chattext")!.click();
    flushSync();
    expect(readRow().map(({ text }) => text)).toContain("edit box");
    expect(unreadable(lightSchemes, { labels: true })).toEqual([]);
});

it("keeps the dark cards of the Metatron theme under every dark color scheme", async () => {
    await render("metatron");
    for (const name of darkSchemes) {
        changeColorScheme(name);
        flushSync();
        const { textcolor, textcolor2 } = colorSchemePresets[name];
        expect([
            look("Sender", "Plain", "italic", "bold", "“double”", "‘single’", "link", "1/3"),
            cardBorder(),
        ]).toEqual([
            [
                `Sender: ${textcolor} on #121212`,
                "Plain: #fafafa on #121212",
                "italic: #8C8D93 on #121212",
                "bold: #fafafa on #121212",
                "“double”: #FFB86C on #121212",
                "‘single’: #8BE9FD on #121212",
                "link: #fff on #121212",
                `1/3: ${textcolor2} on #121212`,
            ],
            "1px solid #222222",
        ]);
    }
});

it.each([
    ["a custom text theme", "custom", "#f8f8f2", "", "#121212"],
    ["a custom text theme that lets the card show through", "custom", "#f8f8f2e6", "", "#121212"],
    ["custom CSS", "standard", "#f8f8f2", ":root { --FontColorStandard: #f8f8f2 !important; }", "#121212"],
    ["a custom text theme in a dark color", "custom", "#101010", "", "#f0f0f0"],
])("draws the Metatron theme's cards for the text color of %s", async (_name, textTheme, color, customCSS, card) => {
    await render("metatron");
    settings.ui.textTheme = textTheme;
    settings.ui.customCSS = customCSS;
    settings.ui.customTextTheme = {
        FontColorStandard: color,
        FontColorItalic: "#8C8D93",
        FontColorBold: "#f8f8f2",
        FontColorItalicBold: "#8C8D93",
        FontColorQuote1: "#8BE9FD",
        FontColorQuote2: "#FFB86C",
    };
    changeColorScheme("light");
    flushSync();
    expect(look("Plain")).toEqual([`Plain: ${color} on ${card}`]);
    // The rest of the row follows the card, so that it can be read beside the person's own text.
    const rest = readRow().filter(({ text }) => !["italic", "bold", "both", "‘single’", "“double”"].includes(text));
    expect(rest.filter(({ contrast }) => contrast < READABLE)).toEqual([]);
});

it.each([
    [":root { --FontColorStandard: #fff !important; }", "#fff on #121212"],
    [":root { --FontColorStandard: rgb(248, 248, 242) !important; }", "rgb(248, 248, 242) on #121212"],
    [".chattext p { color: #f8f8f2; }", "#f8f8f2 on #121212"],
    [".chattext { font-size: 1rem; } .chattext p, .chattext li { color: #f8f8f2; }", "#f8f8f2 on #121212"],
    [".chattext li, .chattext, .chattext p { color: #f8f8f2; }", "#f8f8f2 on #121212"],
    [":root { --FontColorStandard: white !important; }", "white on #121212"],
    // What the app cannot read as a color may be a light one.
    [":root { --FontColorStandard: ivory !important; }", "ivory on #121212"],
    [":root { --mine: #f8f8f2; --FontColorStandard: var(--mine) !important; }", "#f8f8f2 on #121212"],
    [":root { --FontColorStandard: #111 !important; }", "#111 on #f0f0f0"],
    [":root { --FontColorStandard: black !important; }", "black on #f0f0f0"],
    [".chattext p { background-color: #f8f8f2; }", "#0f172a on #f8f8f2"],
    [".chattext blockquote, .chattext pre { color: #f8f8f2; }", "#0f172a on #f0f0f0"],
])("draws the Metatron theme's cards under a light color scheme for %s", async (customCSS, expected) => {
    await render("metatron");
    settings.ui.customCSS = customCSS;
    changeColorScheme("light");
    flushSync();
    expect(look("Plain")).toEqual([`Plain: ${expected}`]);
    expect(readRow().filter(({ contrast }) => contrast < READABLE)).toEqual([]);
});

/** Puts the mounted row on the screen that `ChatScreen.svelte` draws between a picture of one color and the text. */
function overPicture(picture: string) {
    target.style.backgroundColor = picture;
    const screen = target.querySelector<HTMLElement>(".default-chat-screen")!;
    screen.style.backgroundColor = "var(--risu-text-screen)";
}

it.each([
    ["Waifulike", "waifu", "", "#000000"],
    ["Waifulike", "waifu", "", "#ffffff"],
    ["Standard Risu", "", "picture", "#000000"],
    ["Standard Risu", "", "picture", "#ffffff"],
])("reads everything of %s over a picture under every light color scheme (%#)", async (_n, theme, custom, picture) => {
    settings.ui.customBackground = custom;
    await render(theme);
    overPicture(picture);
    expect(unreadable(lightSchemes, { labels: true })).toEqual([]);
});

it.each([
    ["a dark color scheme", { scheme: "default", textTheme: "standard" }, "Plain: #fafafa on #333333"],
    ["a person's own light text", { scheme: "light", textTheme: "custom" }, "Plain: #f8f8f2 on #333333"],
])("keeps the dark screen over a picture for %s", async (_name, { scheme, textTheme }, expected) => {
    await render("waifu");
    overPicture("#ffffff");
    settings.ui.textTheme = textTheme;
    settings.ui.customTextTheme = {
        FontColorStandard: "#f8f8f2",
        FontColorItalic: "#f8f8f2",
        FontColorBold: "#f8f8f2",
        FontColorItalicBold: "#f8f8f2",
        FontColorQuote1: "#8BE9FD",
        FontColorQuote2: "#FFB86C",
    };
    changeColorScheme(scheme);
    flushSync();
    expect(look("Plain")).toEqual([expected]);
    const rest = readRow().filter(({ text, label }) => !label && !["italic", "both"].includes(text));
    expect(rest.filter(({ contrast }) => contrast < READABLE)).toEqual([]);
});
