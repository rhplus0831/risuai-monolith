// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { language } from "src/lang";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
import { alertConfirm } from "src/ts/alert";
import { findCharacter } from "src/ts/storage/characterStore.svelte";
import { llmSecretState, setMaskedSecrets } from "src/ts/storage/llmSecrets.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { maskSecrets } from "../../../../shared/llmSecrets.ts";
import { normalizeModelProfile } from "../../../../shared/presets.ts";
import ApiKeysSettings from "./ApiKeysSettings.svelte";

let target: HTMLDivElement;
let component: ReturnType<typeof mount> | undefined;

beforeEach(() => {
    vi.mocked(alertConfirm).mockReset().mockResolvedValue(false);
    llmSecretState.queue.splice(0);
    setMaskedSecrets(maskSecrets({}, "llmSecrets"));
    installFlatDatabase({
        characters: [],
        credentials: [],
        modelProfiles: [normalizeModelProfile({ id: "main-profile", name: "Main connection", modelId: "gpt-5.5" })],
    });
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    if (component) await unmount(component);
    component = undefined;
    target.remove();
    vi.restoreAllMocks();
});

function render() {
    component = mount(ApiKeysSettings, { target });
    flushSync();
}

function button(scope: ParentNode, name: string) {
    const found = [...scope.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === name);
    expect(found, `button named ${name}`).toBeDefined();
    return found!;
}

function typeInput(input: HTMLInputElement, value: string) {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
}

describe("ApiKeysSettings", () => {
    it("opens a separate add form and creates a key with its initial secret in one step", async () => {
        render();

        expect(target.querySelector("[data-add-credential-form]")).toBeNull();
        expect(target.textContent).toContain(language.sharedApiKeys.noKeys);

        button(target, language.sharedApiKeys.addKey).click();
        await tick();
        flushSync();

        const form = target.querySelector<HTMLFormElement>("[data-add-credential-form]")!;
        expect(form).not.toBeNull();
        const nameInput = form.querySelector<HTMLInputElement>("#new-credential-name")!;
        const typeSelect = form.querySelector<HTMLSelectElement>("#new-credential-type")!;
        const secretInput = form.querySelector<HTMLInputElement>("#new-credential-secret")!;
        const submitBtn = button(form, language.sharedApiKeys.addKey);
        expect(submitBtn.disabled).toBe(true);

        typeInput(nameInput, "Work Claude");
        changeSelect(typeSelect, "anthropic");
        flushSync();
        typeInput(secretInput, "sk-ant-initial-9999");
        expect(submitBtn.disabled).toBe(false);

        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        await tick();
        flushSync();

        expect(target.querySelector("[data-add-credential-form]")).toBeNull();
        expect(settings.credentials).toEqual([{ id: expect.any(String), name: "Work Claude", type: "anthropic" }]);
        const id = settings.credentials[0].id;
        expect(llmSecretState.queue.map((op) => op.request)).toEqual([
            { kind: "put", path: { kind: "entry", field: "credentials", id }, value: "sk-ant-initial-9999" },
        ]);

        // Created with a secret: stays compact and shows its summary badges without leaking the value.
        const row = target.querySelector<HTMLElement>(`[data-credential-id="${id}"]`)!;
        const toggle = row.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        expect(row.textContent).toContain("Work Claude");
        expect(row.textContent).toContain(language.sharedApiKeys.types.anthropic);
        expect(row.textContent).toContain(language.secretSet);
        expect(row.innerHTML).not.toContain("sk-ant-initial-9999");
    });

    it("auto-expands a newly added key when created without an initial secret", async () => {
        render();

        button(target, language.sharedApiKeys.addKey).click();
        await tick();
        flushSync();

        const form = target.querySelector<HTMLFormElement>("[data-add-credential-form]")!;
        typeInput(form.querySelector<HTMLInputElement>("#new-credential-name")!, "Later Key");
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        await tick();
        flushSync();

        const id = settings.credentials[0].id;
        const row = target.querySelector<HTMLElement>(`[data-credential-id="${id}"]`)!;
        expect(row.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true");
        expect(row.textContent).toContain(language.secretNotSet);
        expect(row.querySelector('input[type="password"]')).not.toBeNull();
        expect(button(row, language.secretSave).disabled).toBe(true);
    });

    it("shows both model profile and character TTS usages in expanded rows and bindings, and unbinds both", async () => {
        installFlatDatabase({
            characters: [
                {
                    type: "character",
                    chaId: "char-1",
                    name: "Alice",
                    oaiTTSConfig: { enabled: true, credentialId: "cred-1", model: "tts-1" },
                } as any,
            ],
            credentials: [{ id: "cred-1", name: "Shared OpenAI", type: "openai" }],
            modelProfiles: [
                normalizeModelProfile({
                    id: "main-profile",
                    name: "Main connection",
                    modelId: "gpt-5.5",
                    credentialId: "cred-1",
                }),
            ],
        });
        setMaskedSecrets(maskSecrets({ credentials: { "cred-1": { key: "sk-openai-SENTINEL-ABCD" } } }, "llmSecrets"));
        render();

        const row = target.querySelector<HTMLElement>('[data-credential-id="cred-1"]')!;
        expect(row.textContent).toContain("Shared OpenAI");
        expect(row.textContent).toContain("…ABCD");
        expect(row.textContent).toContain(language.sharedApiKeys.usageCount(2));

        // Expand row and verify inline usage list + delete action.
        row.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
        flushSync();
        expect(row.textContent).toContain("Main connection");
        expect(row.textContent).toContain("Alice");

        // Bottom bindings section includes both the connection and the character TTS binding.
        const bindingsBox = target.querySelector<HTMLElement>("[data-key-bindings]")!;
        expect(bindingsBox.textContent).toContain("Main connection");
        expect(bindingsBox.textContent).toContain("Alice");

        // Clearing the key asks with everything that uses it and queues nothing on no.
        button(row, language.secretClear).click();
        await tick();
        expect(llmSecretState.queue).toEqual([]);
        expect(alertConfirm).toHaveBeenCalledOnce();
        const question = vi.mocked(alertConfirm).mock.lastCall![0];
        for (const part of ["ABCD", "Main connection", "Alice"]) expect(question).toContain(part);
        vi.mocked(alertConfirm).mockClear();

        // Unbind character TTS from the bottom bindings list.
        const charBindingRow = [...bindingsBox.children].find((el) => el.textContent?.includes("Alice"))!;
        button(charBindingRow, language.sharedApiKeys.removeBinding).click();
        flushSync();

        expect(findCharacter("char-1")?.oaiTTSConfig?.credentialId).toBeUndefined();
        expect(findCharacter("char-1")?.oaiTTSConfig?.model).toBe("tts-1");
        expect(row.textContent).toContain(language.sharedApiKeys.usageCount(1));

        // Deleting confirms with remaining usage and leaves the model profile binding marked as missing.
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        button(row, language.sharedApiKeys.deleteKey).click();
        await tick();
        flushSync();

        expect(alertConfirm).toHaveBeenCalledTimes(1);
        expect(settings.credentials).toEqual([]);
        expect(bindingsBox.textContent).toContain(language.sharedApiKeys.missingKey);
    });
});
