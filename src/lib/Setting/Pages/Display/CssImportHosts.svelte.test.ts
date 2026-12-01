// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it } from "vitest";
import { language } from "src/lang";
import { languageEnglish } from "src/lang/en";
import { languageKorean } from "src/lang/ko";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { cssImportTrust, resetCssImportTrustState } from "src/ts/parser/cssImportTrust.svelte";
import CssImportHosts from "./CssImportHosts.svelte";

let target: HTMLElement;
let instance: ReturnType<typeof mount>;
beforeEach(() => {
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(CssImportHosts, { target });
    flushSync();
});
afterEach(async () => {
    await unmount(instance);
    target.remove();
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
});
function click(label: string) {
    const button = [...target.querySelectorAll("button")].find((element) => element.textContent.trim() === label);
    expect(button).toBeDefined();
    button!.click();
    flushSync();
}
function enter(value: string) {
    const input = target.querySelector("input")!;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    click(language.cssImportTrust.add);
}

it("adds a normalized HTTPS domain, rejects duplicates, and removes the saved grant", () => {
    const version = cssImportTrust.cssImportPolicyVersion;
    enter("https://Fonts.Example.com/style.css");
    expect(settings.ui.allowedCssImportHosts).toEqual(["fonts.example.com"]);
    expect(cssImportTrust.cssImportPolicyVersion).toBe(version + 1);
    expect(target.querySelector("li")?.textContent).toContain("fonts.example.com");
    enter("FONTS.EXAMPLE.COM");
    expect(target.querySelector('[role="alert"]')?.textContent).toBe(language.cssImportTrust.duplicate);
    click(language.cssImportTrust.remove);
    expect(settings.ui.allowedCssImportHosts).toEqual([]);
    expect(target.querySelector("li")).toBeNull();
    expect(cssImportTrust.cssImportPolicyVersion).toBe(version + 2);
});

it.each(["http://evil.example", "*.example.com", "127.0.0.1", "example.com/path"])("rejects %s inline", (input) => {
    enter(input);
    expect(settings.ui.allowedCssImportHosts).toEqual([]);
    expect(target.querySelector('[role="alert"]')?.textContent).toBe(language.cssImportTrust.invalid);
    expect(target.querySelector("input")?.getAttribute("aria-invalid")).toBe("true");
});

it("reports the approval limit without silently losing a grant", () => {
    settings.ui.allowedCssImportHosts = Array.from({ length: 100 }, (_, i) => `font${i}.example`);
    enter("another.example");
    expect(settings.ui.allowedCssImportHosts).toHaveLength(100);
    expect(target.querySelector('[role="alert"]')?.textContent).toBe(language.cssImportTrust.limit);
});

it("provides matching English and Korean approval strings", () => {
    expect(Object.keys(languageKorean.cssImportTrust).sort()).toEqual(
        Object.keys(languageEnglish.cssImportTrust).sort(),
    );
    expect(Object.values(languageKorean.cssImportTrust).every((text) => text.length > 0)).toBe(true);
});
