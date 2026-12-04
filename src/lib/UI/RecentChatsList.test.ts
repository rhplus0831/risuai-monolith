import { flushSync, mount, tick, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import { language } from "src/lang";
import { openPinnedChat } from "src/ts/globalApi.svelte";
import RecentChatsList from "./RecentChatsList.svelte";
import type { RecentChatItem } from "./recentChatsProjection";

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("./GUI/LazyCharImage.svelte", () => ({ default: () => {} }));

it("renders previews and statuses, expands the list, searches hidden rows and opens the matching chat", async ({
    onTestFinished,
}) => {
    const items: RecentChatItem[] = [
        {
            chaId: "a",
            chatId: "story",
            chatName: "Story",
            characterName: "Alice",
            characterImage: "",
            agoText: "2 min. ago",
            lastMessageAt: 3,
            preview: "The beginning",
        },
        {
            chaId: "b",
            chatId: "story",
            chatName: "한국 여행",
            characterName: "Bob",
            characterImage: "",
            agoText: "3 min. ago",
            lastMessageAt: 2,
            preview: "서울역 도착",
        },
    ];
    const target = document.createElement("div");
    document.body.append(target);
    const onAfterOpen = vi.fn();
    const instance = mount(RecentChatsList, {
        target,
        props: {
            items,
            statuses: new Map([["a\0story", "generating" as const]]),
            collapsedLimit: 1,
            showSearch: true,
            onAfterOpen,
        },
    });
    onTestFinished(async () => {
        await unmount(instance);
        target.remove();
        vi.clearAllMocks();
    });
    flushSync();

    const rows = () => [...target.querySelectorAll<HTMLButtonElement>("[data-recent-chat]")];
    const show = () => target.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    const search = (query: string) => {
        const input = target.querySelector<HTMLInputElement>("[data-recent-chats-search]")!;
        input.value = query;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    };
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain("Alice · 2 min. ago");
    expect(rows()[0].textContent).toContain("The beginning");
    expect(rows()[0].querySelector('[role="status"]')?.getAttribute("aria-label")).toBe(
        language.chatStatus.generating("Story"),
    );
    expect(show().textContent?.trim()).toBe(language.recentChats.showAll);
    show().click();
    flushSync();
    expect(rows()).toHaveLength(2);
    expect(rows()[1].querySelector('[role="status"]')).toBeNull();
    expect(show().textContent?.trim()).toBe(language.recentChats.showFewer);
    show().click();
    flushSync();
    expect(rows()).toHaveLength(1);

    search("ㅅㅇㅇ");
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain("한국 여행");
    rows()[0].click();
    await tick();
    expect(openPinnedChat).toHaveBeenCalledExactlyOnceWith({ chaId: "b", chatId: "story" });
    expect(onAfterOpen).toHaveBeenCalledOnce();
    search("absent");
    expect(rows()).toHaveLength(0);
    expect(target.textContent).toContain(language.recentChats.noResults);
});
