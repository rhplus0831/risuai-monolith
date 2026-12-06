import { expect, it } from "vitest";
import { formatChatMessagePreview } from "./chats.ts";

it("collapses whitespace before bounding the message preview and marks truncation with an ellipsis", () => {
    expect(formatChatMessagePreview("  Hello\t\n   world  ")).toBe("Hello world");
    expect(formatChatMessagePreview("Hello   world", 6)).toBe("Hello…");
    expect(formatChatMessagePreview("x".repeat(120))).toBe("x".repeat(120));
    expect(formatChatMessagePreview("x".repeat(121))).toBe("x".repeat(119) + "…");
});

it("truncates the message preview before a split surrogate pair", () => {
    expect(formatChatMessagePreview("Hi😀 there", 4)).toBe("Hi…");
    expect(formatChatMessagePreview("Hi😀 there", 5)).toBe("Hi😀…");
});

it.each([null, undefined, { data: "hello" }, 42, "", "\n \t"])("omits the preview for %j", (data) => {
    expect(formatChatMessagePreview(data)).toBeUndefined();
});
