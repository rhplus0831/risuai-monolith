// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { maskSecrets, type SecretPath } from "../../../../shared/llmSecrets.ts";
import { llmSecretState, setMaskedSecrets } from "src/ts/storage/llmSecrets.svelte";
import { reactiveProps } from "../tests/reactiveProps.svelte";

// The credential input. It shows the stored key's status (set, with its hint; not set; saving) and
// never its value; a draft replaces the key once, on Enter or the button (no blur submit), and is
// emptied when queued; an empty draft submits nothing; the draft belongs to its path and is dropped
// when the input is moved to another target; clearing asks first, then queues a clear and never the draft.

vi.mock("src/lang", () => ({
    language: {
        secretSet: "Set",
        secretNotSet: "Not set",
        secretSaving: "saving",
        secretSave: "Save",
        secretReplace: "Replace",
        secretClear: "Clear",
        secretClearConfirm: (hint: string, uses: string) => `Clear the key …${hint}? ${uses}`,
    },
}));
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { alertConfirm } from "src/ts/alert";
import SecretInput from "./SecretInput.svelte";

// A named key's entry (`credentials`, the one entry map).
const entryPath = (id: string): SecretPath => ({ kind: "entry", field: "credentials", id });
const queued = () => llmSecretState.queue.map((op) => op.request);

let target: HTMLElement;
const mounted: ReturnType<typeof mount>[] = [];

function render(props: {
    kind?: "llmSecrets" | "secrets";
    path: SecretPath;
    uses?: () => string;
    onchange?: () => void;
}) {
    const instance = mount(SecretInput, { target, props });
    mounted.push(instance);
    flushSync();
    const input = () => target.querySelector("input") as HTMLInputElement;
    const buttons = () => [...target.querySelectorAll("button")] as HTMLButtonElement[];
    const button = (label: string) => buttons().find((b) => b.textContent?.trim() === label) ?? null;
    const status = () => target.querySelector("span")!.textContent!.replace(/\s+/g, " ").trim();
    const type = (value: string) => {
        input().value = value;
        input().dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    };
    const enter = () => {
        target.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        flushSync();
    };
    /** Presses Clear and leaves its question open; the returned function answers it. */
    const pressClear = () => {
        let answer!: (confirmed: boolean) => void;
        vi.mocked(alertConfirm).mockReset();
        vi.mocked(alertConfirm).mockReturnValue(new Promise((resolve) => (answer = resolve)));
        button("Clear")!.click();
        flushSync();
        return async (confirmed: boolean) => {
            answer(confirmed);
            await tick();
            flushSync();
        };
    };
    return { input, button, status, type, enter, pressClear };
}

beforeEach(() => {
    llmSecretState.queue.splice(0);
    setMaskedSecrets(
        maskSecrets({ openAIKey: "sk-stored-SENTINEL-AAAA", credentials: { a: { key: "pk-a" } } }, "llmSecrets"),
    );
    target = document.createElement("div");
    document.body.appendChild(target);
});

afterEach(async () => {
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
    document.body.replaceChildren();
});

describe("SecretInput", () => {
    it("shows the status without the value, submits a draft once on Enter or the button, and submits nothing empty", () => {
        const onchange = vi.fn();
        const { input, button, status, type, enter } = render({ path: { kind: "flat", field: "openAIKey" }, onchange });
        expect(status()).toBe("Set (…AAAA)");
        expect(target.innerHTML).not.toContain("sk-stored");
        expect(input().value).toBe("");
        expect(button("Clear")).not.toBeNull();

        // Empty draft: the button is disabled and Enter queues nothing.
        expect(button("Replace")!.disabled).toBe(true);
        enter();
        button("Replace")!.click();
        flushSync();
        expect(queued()).toEqual([]);
        expect(onchange).not.toHaveBeenCalled();

        type("sk-typed-VALUE");
        expect(button("Replace")!.disabled).toBe(false);
        enter();
        expect(queued()).toEqual([
            { kind: "put", path: { kind: "flat", field: "openAIKey" }, value: "sk-typed-VALUE" },
        ]);
        expect(onchange).toHaveBeenCalledTimes(1);
        // The draft is consumed: the field is empty, and a blur or a second Enter queues nothing more.
        expect(input().value).toBe("");
        input().dispatchEvent(new Event("blur", { bubbles: true }));
        input().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
        enter();
        flushSync();
        expect(queued()).toHaveLength(1);
        expect(status()).toBe("Set · saving");
        expect(target.innerHTML).not.toContain("sk-typed");

        // The button submits the next draft, once.
        type("sk-second");
        button("Replace")!.click();
        flushSync();
        expect(queued().map((request) => (request as { value: string }).value)).toEqual([
            "sk-typed-VALUE",
            "sk-second",
        ]);
        expect(input().value).toBe("");
    });

    it("drops the draft when the input is moved to another path, and a clear queues a clear and never the draft", async () => {
        const props = reactiveProps({ path: entryPath("a") as SecretPath });
        const { input, button, status, type, pressClear } = render(props);
        expect(status()).toBe("Set");
        type("draft-for-a");
        props.path = entryPath("b");
        flushSync();
        expect(input().value).toBe("");
        expect(status()).toBe("Not set");
        expect(button("Save")).not.toBeNull();
        expect(button("Save")!.disabled).toBe(true);
        expect(button("Replace")).toBeNull();
        expect(button("Clear")).toBeNull();
        expect(queued()).toEqual([]);

        props.path = entryPath("a");
        flushSync();
        type("draft-never-sent");
        await pressClear()(true);
        expect(queued()).toEqual([{ kind: "put", path: entryPath("a"), value: "" }]);
        expect(input().value).toBe("");
        expect(status()).toBe("Not set · saving");
        // Acknowledged by the server (the queue emptied, the masked record replaced): not set, no button.
        llmSecretState.queue.splice(0);
        setMaskedSecrets(maskSecrets({ openAIKey: "sk-stored-SENTINEL-AAAA", credentials: {} }, "llmSecrets"));
        flushSync();
        expect(status()).toBe("Not set");
        expect(button("Save")).not.toBeNull();
        expect(button("Clear")).toBeNull();
    });

    it("clears nothing before the question, which names the key and its uses, is answered with yes", async () => {
        const onchange = vi.fn();
        const path: SecretPath = { kind: "flat", field: "openAIKey" };
        const { input, type, pressClear } = render({ path, uses: () => "Connection: Harbor", onchange });
        type("typed-meanwhile");
        const answer = pressClear();
        expect(queued()).toEqual([]);
        expect(alertConfirm).toHaveBeenCalledExactlyOnceWith("Clear the key …AAAA? Connection: Harbor");
        await answer(false);
        expect(queued()).toEqual([]);
        expect(input().value).toBe("typed-meanwhile");
        expect(onchange).not.toHaveBeenCalled();

        await pressClear()(true);
        expect(queued()).toEqual([{ kind: "put", path, value: "" }]);
        expect(input().value).toBe("");
        expect(onchange).toHaveBeenCalledOnce();
    });

    it.each([
        { meanwhile: "the input shows another key", moved: true, stored: "sk-stored-SENTINEL-AAAA" },
        { meanwhile: "another device replaced the key", moved: false, stored: "sk-stored-SENTINEL-BBBB" },
    ])("leaves the key when $meanwhile while the question is open", async ({ moved, stored }) => {
        const props = reactiveProps({ path: { kind: "flat", field: "openAIKey" } as SecretPath });
        const { pressClear } = render(props);
        const answer = pressClear();
        if (moved) props.path = entryPath("a");
        setMaskedSecrets(maskSecrets({ openAIKey: stored, credentials: { a: { key: "pk-a" } } }, "llmSecrets"));
        flushSync();
        await answer(true);
        expect(queued()).toEqual([]);
    });

    it("clears a key whose save was acknowledged while the question was open", async () => {
        const path: SecretPath = { kind: "flat", field: "openAIKey" };
        const { type, enter, pressClear } = render({ path });
        type("sk-typed-SENTINEL-CCCC");
        enter();
        const answer = pressClear();
        llmSecretState.queue.splice(0);
        setMaskedSecrets(maskSecrets({ openAIKey: "sk-typed-SENTINEL-CCCC" }, "llmSecrets"));
        flushSync();
        await answer(true);
        expect(queued()).toEqual([{ kind: "put", path, value: "" }]);
    });
});

it("renders auxiliary status and queues replacement and clear in the secrets kind", async () => {
    llmSecretState.queue.splice(0);
    setMaskedSecrets({ deeplOptions: { key: { set: true, hint: "ABCD" }, freeApi: true } }, [], "secrets");
    const { input, status, type, enter, pressClear } = render({
        kind: "secrets",
        path: { kind: "nested", field: "deeplOptions" },
    });
    expect(status()).toBe("Set (…ABCD)");
    expect(input().type).toBe("password");
    expect(input().value).toBe("");
    type("replacement-SENTINEL");
    enter();
    expect(input().value).toBe("");
    expect(status()).toBe("Set · saving");
    await pressClear()(true);
    expect(llmSecretState.queue.map(({ resourceKind, request }) => ({ resourceKind, request }))).toEqual([
        {
            resourceKind: "secrets",
            request: { kind: "put", path: { kind: "nested", field: "deeplOptions" }, value: "replacement-SENTINEL" },
        },
        {
            resourceKind: "secrets",
            request: { kind: "put", path: { kind: "nested", field: "deeplOptions" }, value: "" },
        },
    ]);
    expect(status()).toBe("Not set · saving");
    expect(target.innerHTML).not.toContain("replacement-SENTINEL");
});
