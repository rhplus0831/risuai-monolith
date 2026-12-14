// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reactiveProps } from "./tests/reactiveProps.svelte";

const { hordeMock, discoveryMock } = vi.hoisted(() => ({
    hordeMock: vi.fn(),
    discoveryMock: vi.fn(),
}));

vi.mock("src/ts/horde/getModels", () => ({
    getHordeModels: () => hordeMock(),
}));

vi.mock("src/ts/model/modellist", async (importOriginal) => {
    const actual = await importOriginal<typeof import("src/ts/model/modellist")>();
    return {
        ...actual,
        registerModelDynamic: (profileId?: string) => discoveryMock(profileId),
    };
});

import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import ModelList from "./ModelList.svelte";

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

let target: HTMLElement;
const mounted: ReturnType<typeof mount>[] = [];

beforeEach(() => {
    installFlatDatabase({ customModels: [] });
    hordeMock.mockResolvedValue([{ name: "test-horde-model", performance: 12.34 }]);
    discoveryMock.mockResolvedValue(undefined);
    target = document.createElement("div");
    document.body.appendChild(target);
});

afterEach(async () => {
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
    document.body.replaceChildren();
    vi.clearAllMocks();
});

function openTrigger(): HTMLButtonElement {
    const button = target.querySelector("button") as HTMLButtonElement | null;
    expect(button).not.toBeNull();
    return button!;
}

describe("ModelList", () => {
    it("opens to the active model's provider, lets the user switch providers, and writes the chosen model id", async () => {
        const props = reactiveProps({ value: "gemini-4-carbon", profileId: "prof-1" });
        mounted.push(mount(ModelList, { target, props }));
        flushSync();

        expect(openTrigger().textContent).toContain("Google Cloud Gemini 4 Carbon");

        openTrigger().click();
        flushSync();
        await settle();

        expect(discoveryMock).toHaveBeenCalledWith("prof-1");
        expect(hordeMock).not.toHaveBeenCalled();

        const dialog = target.querySelector('[role="dialog"]');
        expect(dialog).not.toBeNull();
        expect(
            dialog!.querySelector('[data-provider-rail="provider:Google Cloud"]')?.getAttribute("aria-current"),
        ).toBe("true");

        const carbonRow = dialog!.querySelector('[data-model-id="gemini-4-carbon"]');
        expect(carbonRow).not.toBeNull();
        expect(carbonRow!.getAttribute("aria-pressed")).toBe("true");
        expect(carbonRow!.textContent).toContain("Gemini 4 Carbon");
        expect(carbonRow!.textContent).toContain("gemini-4-carbon");

        // Switch to Anthropic and choose a model.
        const anthropicRail = dialog!.querySelector('[data-provider-rail="provider:Anthropic"]') as HTMLButtonElement;
        expect(anthropicRail).not.toBeNull();
        anthropicRail.click();
        flushSync();

        const firstAnthropicModel = dialog!.querySelector('[data-model-id^="claude"]') as HTMLButtonElement;
        expect(firstAnthropicModel).not.toBeNull();
        const chosenId = firstAnthropicModel.getAttribute("data-model-id")!;
        firstAnthropicModel.click();
        flushSync();

        expect(props.value).toBe(chosenId);
        expect(target.querySelector('[role="dialog"]')).toBeNull();
    });

    it("searches across all providers and offers to reveal hidden unrecommended matches", async () => {
        const props = reactiveProps({ value: "gemini-4-argon" });
        mounted.push(mount(ModelList, { target, props }));
        flushSync();

        openTrigger().click();
        flushSync();

        const searchInput = target.querySelector('input[type="text"]') as HTMLInputElement;
        expect(searchInput).not.toBeNull();

        // Search for a legacy Gemini 2.5 model while showUnrec is off.
        searchInput.value = "gemini-2.5-pro";
        searchInput.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();

        expect(target.querySelector('[data-model-id="gemini-2.5-pro"]')).toBeNull();
        const revealButton = Array.from(target.querySelectorAll('[role="dialog"] button')).find((btn) =>
            btn.textContent?.includes("unrecommended"),
        ) as HTMLButtonElement | undefined;
        expect(revealButton).toBeDefined();

        revealButton!.click();
        flushSync();

        expect(target.querySelector('[data-model-id="gemini-2.5-pro"]')).not.toBeNull();
    });

    it("lazily fetches Horde models only when the Horde provider is selected and closes on Escape", async () => {
        const props = reactiveProps({ value: "gemini-4-carbon" });
        mounted.push(mount(ModelList, { target, props }));
        flushSync();

        openTrigger().click();
        flushSync();
        expect(hordeMock).not.toHaveBeenCalled();

        const hordeRail = target.querySelector('[data-provider-rail="__horde__"]') as HTMLButtonElement;
        expect(hordeRail).not.toBeNull();
        hordeRail.click();
        flushSync();
        await settle();
        flushSync();

        expect(hordeMock).toHaveBeenCalledTimes(1);
        expect(target.querySelector('[data-model-id="horde:::auto"]')).not.toBeNull();
        expect(target.querySelector('[data-model-id="horde:::test-horde-model"]')).not.toBeNull();

        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        flushSync();
        expect(target.querySelector('[role="dialog"]')).toBeNull();
    });
});
