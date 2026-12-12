import { expect, it, vi } from "vitest";
import type { loreBook } from "../../database.ts";
import type { RisuAccessCharacter, RisuAccessHost } from "./host.ts";
import { createRisuAccess } from "./index.ts";

function setup() {
    const lorebook = ["North", "South"].map((content): loreBook => ({
        comment: "Town",
        content,
        key: content,
        secondkey: "",
        mode: "normal",
        insertorder: 100,
        selective: false,
        alwaysActive: false,
    }));
    const regex = ["north", "south"].map((pattern) => ({
        comment: "Town",
        in: pattern,
        out: "city",
        type: "editdisplay",
    }));
    const additionalAssets: RisuAccessCharacter["additionalAssets"] = [
        ["Town", "north", "png"],
        ["Town", "south", "png"],
    ];
    const character = {
        chaId: "c",
        name: "Mira",
        desc: "Guide",
        firstMessage: "Hello",
        notes: "unlisted",
        globalLore: lorebook,
        customscript: regex,
        additionalAssets,
    } as RisuAccessCharacter;
    const module = { id: "m", name: "Maps", description: "", lorebook, regex };
    const write = vi.fn(() => ({ ok: true as const }));
    const confirm = vi.fn(async () => true);
    const host = {
        getCharacter: () => character,
        findCharacter: () => character,
        characters: () => [character],
        currentMessages: async (_char, count = 101, offset = 0) => {
            const end = Math.max(0, 101 - offset);
            const start = Math.max(0, end - count);
            return Array.from({ length: end - start }, (_, i) => ({ role: "user" as const, data: String(start + i) }));
        },
        updateCharacter: write,
        findModule: () => module,
        modules: () => [module],
        enabledModules: () => [],
        updateModule: write,
        confirm,
    } satisfies RisuAccessHost;
    const access = createRisuAccess(host);
    async function call(name: string, args: Record<string, unknown>) {
        const [reply] = await access.call(name, args);
        if (reply.type !== "text") throw new Error("Expected a text reply");
        return reply.text;
    }
    return { call, tools: access.tools(), write, confirm, lorebook };
}

it("returns basic character fields when only the required id is supplied", async () => {
    const { call } = setup();
    expect(JSON.parse(await call("risu-get-character-info", { id: "c" }))).toEqual({
        id: "c",
        name: "Mira",
        description: "Guide",
        greeting: "Hello",
    });
});

it("advertises the actual default and maximum number of chat messages", async () => {
    const { call, tools } = setup();
    const name = "risu-get-chat-history";
    const count = tools.find((tool) => tool.name === name)!.inputSchema.properties.count;
    expect(count).toMatchObject({ default: 20, maximum: 100, description: expect.stringContaining("100") });
    expect(JSON.parse(await call(name, { id: "c" }))).toHaveLength(count.default);
    expect(JSON.parse(await call(name, { id: "c", count: 101 }))).toHaveLength(count.maximum);
    expect(JSON.parse(await call(name, { id: "c", count: 2, offset: 1 }))).toEqual([
        { type: "text", text: "User: 99" },
        { type: "text", text: "User: 98" },
    ]);
});

it.each([
    "risu-set-character-lorebook",
    "risu-delete-character-lorebook",
    "risu-set-character-regex-scripts",
    "risu-delete-character-regex-scripts",
    "risu-delete-character-additional-assets",
    "risu-set-module-lorebook",
    "risu-delete-module-lorebook",
    "risu-set-module-regex-script",
    "risu-delete-module-regex-script",
])("%s refuses an ambiguous display name before asking for consent", async (name) => {
    const { call, write, confirm } = setup();
    const id = name.includes("-module-") ? "m" : "c";
    const target = name.endsWith("-assets") ? { assetName: "Town" } : { name: "Town" };
    expect(await call(name, { id, ...target })).toMatch(/^Error: .*"Town".*ambiguous/i);
    expect(confirm).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
});

it.each(["character", "module"])("rechecks the %s entry name after consent", async (kind) => {
    const { call, write, confirm, lorebook } = setup();
    const other = lorebook.pop()!;
    confirm.mockImplementationOnce(async () => {
        lorebook.push(other);
        return true;
    });
    expect(await call(`risu-delete-${kind}-lorebook`, { id: kind === "module" ? "m" : "c", name: "Town" })).toMatch(
        /^Error: .*ambiguous/i,
    );
    expect(write).not.toHaveBeenCalled();
});
