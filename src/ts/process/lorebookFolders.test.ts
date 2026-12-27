import { describe, expect, it } from "vitest";
import type { loreBook } from "../storage/database.svelte";
import { folderKey, getLoreBookSubtree, shownFolderKeysWithout } from "./lorebookFolders";

function book(key: string, mode: loreBook["mode"], folder?: string): loreBook {
    return {
        key,
        mode,
        folder,
        comment: key,
        content: "",
        insertorder: 100,
        alwaysActive: false,
        secondkey: "",
        selective: false,
    };
}

describe("lorebook folder subtrees", () => {
    it("finds descendants regardless of array order and preserves unrelated folders", () => {
        const root = book("root", "folder");
        const nested = book("nested", "folder", "root");
        const leaf = book("leaf", "normal", "nested");
        const other = book("other", "folder");
        expect(getLoreBookSubtree([leaf, other, nested, root], root)).toEqual(new Set([root, nested, leaf]));
    });

    it("terminates for cyclic folder references", () => {
        const a = book("a", "folder", "b");
        const b = book("b", "folder", "a");
        const leaf = book("leaf", "normal", "b");
        expect(getLoreBookSubtree([a, b, leaf], a)).toEqual(new Set([a, b, leaf]));
    });

    it("does not treat a normal entry activation key as a folder id", () => {
        const normal = book("same key", "normal");
        const unrelated = book("unrelated", "normal", "same key");
        expect(getLoreBookSubtree([normal, unrelated], normal)).toEqual(new Set([normal]));
    });

    it("treats empty and missing folder keys as owning no entries", () => {
        const blank = book("", "folder");
        const rootEntry = book("root", "normal", "");
        expect(folderKey(blank)).toBeNull();
        expect(getLoreBookSubtree([blank, rootEntry], blank)).toEqual(new Set([blank]));
    });

    it("does not expand a descendant subfolder whose key is still shown by another live folder", () => {
        const outer = book("outer", "folder");
        const inner = book("shared", "folder", "outer");
        const otherRoot = book("shared", "folder");
        const deep = book("deep", "folder", "shared");
        const leaf = book("leaf", "normal", "deep");
        const list = [outer, inner, otherRoot, deep, leaf];
        const kept = shownFolderKeysWithout(list, outer);
        expect(kept.has("shared")).toBe(true);
        expect(getLoreBookSubtree(list, outer, kept)).toEqual(new Set([outer, inner]));
    });
});
