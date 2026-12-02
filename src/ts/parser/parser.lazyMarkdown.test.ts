import { expect, it, vi } from "vitest";
import { installFlatDatabase } from "../storage/tests/installFlatDatabase";
import { postTranslationParse } from "./parser.svelte";

const loads = vi.hoisted(() => ({ math: vi.fn(), highlighting: vi.fn() }));

vi.mock("katex", async (importOriginal) => {
    loads.math();
    return importOriginal<typeof import("katex")>();
});

vi.mock("highlight.js/lib/core", async (importOriginal) => {
    loads.highlighting();
    return importOriginal<typeof import("highlight.js/lib/core")>();
});

it("loads KaTeX and Highlight.js only when Markdown uses math and fenced code", async () => {
    installFlatDatabase({ characters: [] });
    expect(await postTranslationParse("A **plain** paragraph.")).toContain("<strong>plain</strong>");
    expect(loads.math).not.toHaveBeenCalled();
    expect(loads.highlighting).not.toHaveBeenCalled();

    const math = await postTranslationParse("Area: $$r^2$$");
    expect(math).toContain("<math");
    expect(math).toContain("<msup>");
    expect(loads.math).toHaveBeenCalledTimes(1);
    expect(loads.highlighting).not.toHaveBeenCalled();

    const code = await postTranslationParse("```javascript\nconst total = 3;\n```");
    expect(code).toContain('<span class="hljs-keyword">const</span>');
    expect(code).toContain('<span class="hljs-number">3</span>');
    expect(loads.highlighting).toHaveBeenCalledTimes(1);
    expect(loads.math).toHaveBeenCalledTimes(1);
});
