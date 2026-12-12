import katex from "katex";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installFlatDatabase } from "../../storage/tests/installFlatDatabase";
import { applyMarkdownToNode, ParseMarkdown, parseMarkdownSafe, postTranslationParse } from "../parser.svelte";

vi.unmock("katex");

beforeEach(() => {
    installFlatDatabase({ characters: [] });
});
afterEach(() => {
    vi.restoreAllMocks();
});

it("keeps parameterized macro definitions in the message source and renders adjacent ordinary formulas", async () => {
    const render = vi.spyOn(katex, "renderToString");
    const definition = String.raw`$$\def\word#1{a#1}\word{b}$$`;
    const html = await ParseMarkdown(`${definition} then $$r^2$$`);
    expect(render.mock.calls.map(([source]) => source)).toEqual(["r^2"]);
    expect(render).toHaveBeenCalledWith("r^2", expect.objectContaining({ maxExpand: 128 }));
    expect(html).toContain(definition);
    expect(render.mock.results[0].value).toContain("<msup>");
});

it("uses the same guard for translated formulas and synchronous renderers after loading KaTeX", async () => {
    const render = vi.spyOn(katex, "renderToString");
    const definition = String.raw`$$\newcommand{\word}[1]{#1}\word{b}$$`;
    expect(await postTranslationParse(definition)).toContain(definition);
    expect(parseMarkdownSafe(definition)).toContain(definition);
    const body = document.createElement("div");
    body.textContent = definition;
    applyMarkdownToNode(body);
    expect(body.textContent).toContain(definition);
    expect(render).not.toHaveBeenCalled();
    expect(await postTranslationParse(String.raw`$$\frac{1}{2}$$`)).toContain("<mfrac>");
});

it("allows short macros without parameters within a smaller expansion budget", async () => {
    const render = vi.spyOn(katex, "renderToString");
    const source = String.raw`\def\word{a}\word`;
    const html = await postTranslationParse("$$" + source + "$$");
    expect(html).toContain("<mi>a</mi>");
    expect(render).toHaveBeenCalledWith(source, expect.objectContaining({ maxExpand: 16 }));
});

it("leaves a repeatedly expanded macro in the source and renders the next formula", async () => {
    const definition = String.raw`\def\word{a}`;
    const block = "$$" + definition + String.raw`\word`.repeat(17) + "$$";
    vi.spyOn(console, "error").mockImplementation(() => {});
    const html = await postTranslationParse(block + " $$x$$");
    expect(html).toContain(block);
    expect(html).toContain("<mi>x</mi>");
});

it("reserves room for the expanded bodies of declarations even across separate formulas", async () => {
    const render = vi.spyOn(katex, "renderToString").mockReturnValue("formula");
    const source = String.raw`\def\word{a}\word`.padEnd(256);
    const block = "$$" + source + "$$";
    const html = await postTranslationParse([block, block, "$$z$$"].join(" "));
    expect(render).toHaveBeenCalledTimes(2);
    expect(html).toContain("formula formula $$z$$");
});

it("limits formula length and total math input before rendering, then resets for a new render", async () => {
    const render = vi.spyOn(katex, "renderToString").mockReturnValue("formula");
    const block = "$$" + "x".repeat(2048) + "$$";
    const over = "$$" + "x".repeat(2049) + "$$";
    const html = await postTranslationParse([over, block, block, block, block, "$$z$$"].join(" "));
    expect(render).toHaveBeenCalledTimes(4);
    expect(html).toContain(over);
    expect(html).toContain("formula formula formula formula $$z$$");
    expect(await postTranslationParse("$$z$$")).toContain("formula");
    expect(render).toHaveBeenCalledTimes(5);
});

it("bounds the number of KaTeX calls for tiny formulas", async () => {
    const render = vi.spyOn(katex, "renderToString").mockReturnValue("formula");
    const html = await postTranslationParse("$$a$$ ".repeat(64) + "$$b$$");
    expect(render).toHaveBeenCalledTimes(64);
    expect(html).toContain("$$b$$");
});
