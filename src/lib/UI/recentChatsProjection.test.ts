import { expect, it, vi } from "vitest";
import type { AnyClientCharacter } from "src/ts/storage/characterStore.svelte";
import { prepareQuery } from "src/ts/util/koreanSearch";
import { collectRecentChats, filterRecentChats } from "./recentChatsProjection";

const characters = [
    { chaId: "older", name: "민수", type: "character", image: "minsu.png" },
    { chaId: "newer", name: "Jin", type: "character" },
    { chaId: "trashed", name: "Trashed", type: "character", trashTime: 5 },
    { chaId: "archived", name: "Archived", type: "group" },
    { chaId: "§playground", name: "Playground", type: "character" },
] as AnyClientCharacter[];
const now = 36_000_000;
const options = { now, unknownText: "Unknown", agoFormatter: new Intl.RelativeTimeFormat("en") };
const recent = { id: "recent", name: "오늘 일기", lastMessageAt: now - 120_000, lastMessagePreview: "좋은 아침" };
const older = { id: "old", name: "Yesterday", lastMessageAt: now - 7_200_000 };
const summaries = vi.fn((id: string) =>
    id === "older"
        ? [
              older,
              { id: "in-trash", name: "Trashed chat", lastMessageAt: now, trashedAt: 1 },
              { id: "undated", name: "Undated", lastMessagePreview: "No date" },
              { id: "invalid", name: "Invalid", lastMessageAt: Infinity },
              { id: "zero", name: "Zero", lastMessageAt: 0 },
          ]
        : [recent],
);

it("lists dated active chats newest first with their previews and relative times", () => {
    summaries.mockClear();
    expect(collectRecentChats(characters, summaries, options)).toEqual([
        {
            chaId: "newer",
            chatId: "recent",
            chatName: "오늘 일기",
            characterName: "Jin",
            characterImage: "",
            lastMessageAt: recent.lastMessageAt,
            preview: "좋은 아침",
            agoText: "2 minutes ago",
        },
        {
            chaId: "older",
            chatId: "old",
            chatName: "Yesterday",
            characterName: "민수",
            characterImage: "minsu.png",
            lastMessageAt: older.lastMessageAt,
            agoText: "2 hours ago",
        },
    ]);
    expect(summaries.mock.calls).toEqual([["older"], ["newer"]]);
});

it.each([
    ["ㅇㄴ ㅇㄱ", ["recent"]],
    ["ㅁㅅ", ["old"]],
    ["ㅈㅇ ㅇㅊ", ["recent"]],
    ["없는", []],
])("matches Korean search %s across chat, character and preview", (query, ids) => {
    const items = collectRecentChats(characters, summaries, options);
    expect(filterRecentChats(items, prepareQuery(query)).map(({ chatId }) => chatId)).toEqual(ids);
});
