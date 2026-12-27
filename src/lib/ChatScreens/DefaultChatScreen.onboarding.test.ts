// @vitest-environment happy-dom

import { expect, it, vi } from "vitest";
import { language } from "src/lang";
import { createOnboarding } from "src/ts/onboarding";
import { flushSync, mountComposer, selectChat, setupComposerTests } from "./tests/defaultChatScreenHarness";

const { io, transcript, authFetch, tts } = await vi.hoisted(async () =>
    (await import("./tests/defaultChatScreenHarness")).createComposerMocks(vi),
);

vi.mock("src/ts/process/tts", () => tts);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: io.confirm,
        alertError: io.alertError,
    }),
);
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch }),
);
vi.mock("src/ts/plugins/plugins.svelte", async () =>
    (await import("src/ts/plugins/tests/pluginsMock")).createPluginLoaderMock(),
);

setupComposerTests(io, transcript);

const onboarding = {
    ...createOnboarding(),
    mode: "html" as const,
    html: "<div>Welcome</div>",
};

it("auto-launches configured onboarding once per new chat and respects dismissal and completed chats", async () => {
    const ui = await mountComposer({
        configureChat: (chat) => {
            chat.message = [];
        },
        configureCharacter: (character) => {
            character.onboarding = onboarding;
        },
    });
    const { onboardingModalStore } = await import("src/ts/stores.svelte");
    const { createChat, setChatMeta } = await import("src/ts/storage/chatStore.svelte");
    expect(onboardingModalStore.open).toBe(true);

    // Dismissing without finishing or skipping must not immediately reopen, even after metadata updates.
    onboardingModalStore.open = false;
    setChatMeta({ chaId: "c", chatId: "a" }, { note: "Updated" });
    flushSync();
    expect(onboardingModalStore.open).toBe(false);
    expect(ui.target.textContent).toContain(language.onboardingAvailable);

    // A completed empty chat never auto-opens onboarding.
    createChat("c", { id: "done-chat", name: "Done", note: "", localLore: [], message: [], onboardingDone: true });
    selectChat("c", "done-chat");
    flushSync();
    expect(onboardingModalStore.open).toBe(false);

    // Manual reopening via the banner still works for chat A without auto-launching again.
    selectChat("c", "a");
    flushSync();
    expect(onboardingModalStore.open).toBe(false);
    const banner = Array.from(ui.target.querySelectorAll("button")).find((button) =>
        button.textContent?.includes(language.onboardingAvailable),
    );
    expect(banner).toBeDefined();
    ui.click(banner!);
    expect(onboardingModalStore.open).toBe(true);
});

it("does not auto-launch onboarding for an existing chat that already has messages", async () => {
    const ui = await mountComposer({
        configureCharacter: (character) => {
            character.onboarding = onboarding;
        },
    });
    const { onboardingModalStore } = await import("src/ts/stores.svelte");
    const { createChat } = await import("src/ts/storage/chatStore.svelte");
    expect(onboardingModalStore.open).toBe(false);
    expect(ui.target.textContent).toContain(language.onboardingAvailable);

    // Switching to a fresh empty chat launches onboarding once.
    createChat("c", { id: "fresh-chat", name: "Fresh", note: "", localLore: [], message: [] });
    selectChat("c", "fresh-chat");
    flushSync();
    expect(onboardingModalStore.open).toBe(true);
});
