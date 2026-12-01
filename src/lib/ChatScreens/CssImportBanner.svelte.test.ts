// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it } from "vitest";
import { language } from "src/lang";
import { settings } from "src/ts/storage/settingsViews.svelte";
import {
    cssImportTrust,
    recordBlockedCssImport,
    resetCssImportTrustState,
    MAX_PENDING_CSS_IMPORT_HOSTS,
} from "src/ts/parser/cssImportTrust.svelte";
import CssImportBanner from "./CssImportBanner.svelte";

let target: HTMLElement;
let instance: ReturnType<typeof mount>;
beforeEach(() => {
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(CssImportBanner, { target });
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

it("appears for blocked domains, explains app-wide trust, and saves Allow immediately", () => {
    expect(target.querySelector('[role="region"]')).toBeNull();
    recordBlockedCssImport("evil.example", "https://evil.example/style.css");
    flushSync();
    expect(target.textContent).toContain("evil.example");
    expect(target.textContent).toContain(language.cssImportTrust.warning);
    expect(target.querySelector('[title="https://evil.example/style.css"]')).not.toBeNull();
    const version = cssImportTrust.cssImportPolicyVersion;
    click(language.cssImportTrust.allow);
    expect(settings.ui.allowedCssImportHosts).toEqual(["evil.example"]);
    expect(cssImportTrust.cssImportPolicyVersion).toBe(version + 1);
    expect(target.querySelector('[role="region"]')).toBeNull();
});

it("ignores a host for this session without granting trust", () => {
    recordBlockedCssImport("evil.example", "https://evil.example/a.css");
    flushSync();
    click(language.cssImportTrust.ignore);
    recordBlockedCssImport("evil.example", "https://evil.example/b.css");
    flushSync();
    expect(target.querySelector('[role="region"]')).toBeNull();
    expect(settings.ui.allowedCssImportHosts).toEqual([]);
    resetCssImportTrustState();
    recordBlockedCssImport("evil.example", "https://evil.example/b.css");
    flushSync();
    expect(target.textContent).toContain("evil.example");
});

it("deduplicates and bounds prompts, and observes approvals written elsewhere", () => {
    recordBlockedCssImport("evil.example", "https://evil.example/a.css");
    recordBlockedCssImport("evil.example", "https://evil.example/b.css");
    expect(cssImportTrust.pendingCssImportHosts).toHaveLength(1);
    settings.ui.allowedCssImportHosts = ["evil.example"];
    flushSync();
    expect(target.querySelector('[role="region"]')).toBeNull();
    for (let i = 0; i < 50; i++) recordBlockedCssImport(`font${i}.example`, `https://font${i}.example/a.css`);
    flushSync();
    expect(target.querySelectorAll("li")).toHaveLength(MAX_PENDING_CSS_IMPORT_HOSTS);
});
