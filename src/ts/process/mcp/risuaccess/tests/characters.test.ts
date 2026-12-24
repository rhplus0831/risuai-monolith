import { describe, expect, it, vi } from "vitest";
import { languageEnglish } from "src/lang/en";
import { plain } from "src/ts/storage/tests/mutationStoresHarness";
import { faultyCalls, lore, luaTrigger, regex, textTool } from "./writerHarness";

// The RisuAccess character tools (`characters.ts`) against the real save adapter and the real
// server store (`storeBackedServer.ts`). Every write tool on a character that is not selected lands
// by `chaId` through `updateCharacter` and is sent by the next cycle; a refused consent, a missing
// entry, a refused patch, and a request with one bad field change nothing and mark nothing (no
// batch after a flush). The consent gate: the write is built from the record as it is after consent
// (a list replaced while the prompt was open), the captured id stays the target through a rename
// and a selection change, and a character removed or turned into a group while the prompt was open
// answers an error without a write. The read tools' output is pinned, including an empty
// `globalLore`. Every character carries the shared defaults (the server normalizes the seeded `c`,
// `addCharacter` prepares the others): `globalLore` is `[]`, `desc` is `""`, and `type` is
// `"character"` unless set.

const writer = await vi.hoisted(async () => (await import("./writerHarness")).createWriterHarness());
vi.mock("src/ts/storage/serverAuth", writer.serverAuth);
vi.mock("src/ts/alert", writer.alert);
vi.mock("src/ts/process/modules", writer.modules);
vi.mock("src/ts/parser/parser.svelte", writer.parser);
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

writer.setup(() => import("../characters"));

/**
 * Boots the harness, adds a second character and selects it (so the seeded `c`, whose `globalLore` is
 * the default empty list, is not the selected one), and loads the character handler on that module graph.
 */
async function boot() {
    const booted = await writer.boot();
    const { CharacterHandler } = await import("../characters");
    const call = textTool(new CharacterHandler());
    const other = booted.characterStore.addCharacter({ name: "Other", desc: "other" });
    booted.selectionModule.selectCharacter(other);
    await booted.sync.flushResources();
    booted.fake.requests.length = 0;
    const saved = (id = "c") => booted.record("characters", id);
    return { ...booted, call, other, saved };
}

describe("write tools on a character that is not selected", () => {
    it("set-character-info writes the remapped fields in one patch by name and by id, and only that record is sent", async () => {
        const { call, sync, fake, saved, character, selectionModule, other } = await boot();
        expect(selectionModule.selectedIndex()).not.toBe(0);
        expect(
            await call("risu-set-character-info", {
                id: "C",
                data: {
                    name: "Renamed",
                    greeting: "hello",
                    description: "desc",
                    replaceGlobalNote: "note",
                    alternateGreetings: ["alt"],
                    backgroundEmbedding: "<style/>",
                },
            }),
        ).toBe("Successfully updated character Renamed");
        expect(writer.confirm).toHaveBeenCalledExactlyOnceWith(
            languageEnglish.mcpAccessPrompt
                .replace("{{tool}}", "risu-set-character-info")
                .replace(
                    "{{action}}",
                    "modify character (C) information: name, greeting, description, replaceGlobalNote, alternateGreetings, backgroundEmbedding",
                ),
        );
        await sync.flushResources();
        expect(saved()).toMatchObject({
            chaId: "c",
            name: "Renamed",
            firstMessage: "hello",
            desc: "desc",
            replaceGlobalNote: "note",
            alternateGreetings: ["alt"],
            backgroundHTML: "<style/>",
        });
        expect(saved()).not.toHaveProperty("greeting");
        expect(saved()).not.toHaveProperty("description");
        expect(saved()).not.toHaveProperty("chats");
        const batches = fake.batchBodies();
        expect(batches).toHaveLength(1);
        expect(batches[0].ops.map((op: any) => `${op.kind}/${op.id}`)).toEqual(["characters/c"]);
        // By id now that the name changed; the selected character is untouched.
        expect(await call("risu-set-character-info", { id: "c", data: { description: "again" } })).toBe(
            "Successfully updated character Renamed",
        );
        await sync.flushResources();
        expect(saved().desc).toBe("again");
        expect(saved(other).desc).toBe("other");
        expect(character(other).desc).toBe("other");
    });

    it("the consent prompt shows replacement patterns in the tool and action names as written", async () => {
        const { call, characterStore } = await boot();
        const name = "Cash $& $' $$ $1";
        characterStore.updateCharacter("c", { name });
        await call("risu-set-character-info", { id: "c", data: { description: "d" } });
        const { tabRisuAccessHostFor } = await import("../host");
        await tabRisuAccessHostFor(null).confirm("tool $& $' $$", "act $& $' $$");
        expect(writer.confirm.mock.calls.map(([message]) => message)).toEqual([
            `risu-set-character-info wants to "modify character (${name}) information: description". Allow this?`,
            `tool $& $' $$ wants to "act $& $' $$". Allow this?`,
        ]);
    });

    it("the lorebook tools add to an empty globalLore, update one entry, and delete it, each saved by the next cycle", async () => {
        const { call, sync, saved, character } = await boot();
        expect(character("c").globalLore).toEqual([]);
        expect(
            await call("risu-set-character-lorebook", {
                id: "c",
                name: "Town",
                content: "A town",
                keys: ["town", "city"],
            }),
        ).toBe('Successfully added lorebook entry "Town" to character C');
        await sync.flushResources();
        expect(saved().globalLore).toEqual([{ ...lore("Town", "A town", "town,city"), bookVersion: 2 }]);
        expect(
            await call("risu-set-character-lorebook", {
                id: "c",
                name: "Town",
                content: "A city",
                newName: "City",
                alwaysActive: true,
            }),
        ).toBe('Successfully updated lorebook entry "Town" for character C');
        expect(await call("risu-set-character-lorebook", { id: "c", name: "Second", content: "s" })).toBe(
            'Successfully added lorebook entry "Second" to character C',
        );
        await sync.flushResources();
        expect(saved().globalLore).toEqual([
            { ...lore("City", "A city", "town,city"), alwaysActive: true, bookVersion: 2 },
            { ...lore("Second", "s"), bookVersion: 2 },
        ]);
        expect(await call("risu-delete-character-lorebook", { id: "c", name: "City" })).toBe(
            'Successfully deleted lorebook entry "City" from character C',
        );
        await sync.flushResources();
        expect(saved().globalLore).toEqual([{ ...lore("Second", "s"), bookVersion: 2 }]);
    });

    it("keeps the keys of a lore entry it makes always active, and stores the keys it is given", async () => {
        const { call, sync, saved, characterStore } = await boot();
        characterStore.updateCharacter("c", { globalLore: [lore("Town", "t", "town,city")] });
        await sync.flushResources();
        await call("risu-set-character-lorebook", { id: "c", name: "Town", alwaysActive: true });
        await sync.flushResources();
        expect(saved().globalLore).toEqual([{ ...lore("Town", "t", "town,city"), alwaysActive: true }]);
        await call("risu-set-character-lorebook", { id: "c", name: "Town", keys: ["village"], alwaysActive: true });
        await call("risu-set-character-lorebook", { id: "c", name: "New", keys: ["k1", "k2"], alwaysActive: true });
        await sync.flushResources();
        expect(saved().globalLore).toEqual([
            { ...lore("Town", "t", "village"), alwaysActive: true },
            { ...lore("New", "", "k1,k2"), alwaysActive: true, bookVersion: 2 },
        ]);
    });

    it.each(["edittrans", "disabled"])(
        "a regex script takes the type %s, which the editor offers too",
        async (type) => {
            const { call, sync, saved, characterStore } = await boot();
            characterStore.updateCharacter("c", { customscript: [regex("a")] });
            await sync.flushResources();
            await call("risu-set-character-regex-scripts", { id: "c", name: "a", type });
            await sync.flushResources();
            expect(saved().customscript).toEqual([{ ...regex("a"), type }]);
        },
    );

    it("the regex, asset, and Lua tools patch their one list and keep the rest of the record", async () => {
        const { call, sync, saved, characterStore } = await boot();
        characterStore.updateCharacter("c", {
            customscript: [regex("a"), regex("b")],
            additionalAssets: [
                ["img", "path/img", "png"],
                ["snd", "path/snd", "mp3"],
            ],
            triggerscript: [luaTrigger("-- old"), { comment: "second", type: "manual", conditions: [], effect: [] }],
            desc: "kept",
        });
        await sync.flushResources();
        expect(
            await call("risu-set-character-regex-scripts", {
                id: "c",
                name: "a",
                out: "changed",
                type: "editinput",
                ableFlag: false,
            }),
        ).toBe('Successfully updated regex script "a" for character C');
        expect(await call("risu-set-character-regex-scripts", { id: "c", name: "new", in: "x", out: "y" })).toBe(
            'Successfully added regex script "new" to character C',
        );
        expect(await call("risu-delete-character-regex-scripts", { id: "c", name: "b" })).toBe(
            'Successfully deleted regex script "b" from character C',
        );
        expect(await call("risu-delete-character-additional-assets", { id: "c", assetName: "img" })).toBe(
            'Successfully deleted additional asset "img" from character C',
        );
        expect(await call("risu-set-character-lua-script", { id: "c", code: "-- new" })).toBe(
            "Successfully updated Lua script for character C",
        );
        await sync.flushResources();
        const record = saved();
        expect(record.customscript).toEqual([
            { ...regex("a"), out: "changed", type: "editinput", ableFlag: false },
            { comment: "new", in: "x", out: "y", type: "editdisplay", flag: "", ableFlag: true },
        ]);
        expect(record.additionalAssets).toEqual([["snd", "path/snd", "mp3"]]);
        // The Lua code is replaced in a copy: the other effect, the conditions, and the second trigger survive.
        expect(record.triggerscript).toEqual([
            luaTrigger("-- new"),
            { comment: "second", type: "manual", conditions: [], effect: [] },
        ]);
        expect(record.desc).toBe("kept");
        expect(await call("risu-get-character-lua-script", { id: "c" })).toBe("-- new");
    });

    it("an empty id addresses the selected character", async () => {
        const { call, sync, saved, other } = await boot();
        expect(await call("risu-set-character-info", { id: "", data: { description: "selected" } })).toBe(
            "Successfully updated character Other",
        );
        await sync.flushResources();
        expect(saved(other).desc).toBe("selected");
        // `c` keeps its default description.
        expect(saved("c").desc).toBe("");
        // The setters that check their arguments still take a missing id for the selected character too.
        expect(await call("risu-set-character-lorebook", { name: "Town", content: "t" })).toBe(
            'Successfully added lorebook entry "Town" to character Other',
        );
    });
});

describe("the character a tool names", () => {
    /** The tools as a caller reaches them: a refused lookup is an answer. */
    async function bootClient() {
        const booted = await boot();
        const { RisuAccessClient } = await import("../client");
        const client = new RisuAccessClient();
        const call = async (tool: string, args: Record<string, unknown>) =>
            (await client.callTool(tool, args)).map((part) => (part.type === "text" ? part.text : "")).join("");
        return { ...booted, call };
    }

    it("is refused when two active characters share the name, and each stays reachable by its id", async () => {
        const { call, characterStore, sync, saved, unchangedEach } = await bootClient();
        characterStore.addCharacter({ chaId: "first", name: "Alice", desc: "one" });
        characterStore.addCharacter({ chaId: "second", name: "Alice", desc: "two" });
        await sync.flushResources();
        const answers = await unchangedEach([
            () => call("risu-set-character-info", { id: "Alice", data: { description: "x" } }),
            () => call("risu-set-character-lorebook", { id: "Alice", name: "Town", content: "x" }),
            () => call("risu-get-character-info", { id: "Alice" }),
            () => call("risu-get-chat-history", { id: "Alice" }),
        ]);
        expect(answers).toEqual(answers.map(() => expect.stringMatching(/^Error: The name "Alice" is ambiguous/)));
        expect(writer.confirm).not.toHaveBeenCalled();

        await call("risu-set-character-info", { id: "second", data: { description: "changed" } });
        await sync.flushResources();
        expect([saved("first").desc, saved("second").desc]).toEqual(["one", "changed"]);
    });

    it("is the active one when the other with that name is in the Trash, which no tool lists or finds", async () => {
        const { call, characterStore, other, sync, saved, unchanged } = await bootClient();
        characterStore.addCharacter({ chaId: "old", name: "Alice", desc: "old", trashTime: 1 });
        characterStore.addCharacter({ chaId: "new", name: "Alice", desc: "new" });
        await sync.flushResources();
        expect(await call("risu-set-character-info", { id: "Alice", data: { description: "changed" } })).toBe(
            "Successfully updated character Alice",
        );
        await sync.flushResources();
        expect([saved("old").desc, saved("new").desc]).toEqual(["old", "changed"]);

        expect(JSON.parse(await call("risu-list-characters", {})).map(({ id }: { id: string }) => id)).toEqual([
            "c",
            other,
            "new",
        ]);
        expect(await unchanged(() => call("risu-set-character-info", { id: "old", data: { description: "x" } }))).toBe(
            "Error: Character with ID old not found.",
        );
    });

    it("is the one with that exact id before any with that name, and a group only when no character has the name", async () => {
        const { call, characterStore, sync } = await bootClient();
        characterStore.addCharacter({ chaId: "decoy", name: "target" });
        characterStore.addCharacter({ chaId: "target", name: "Target" });
        characterStore.addCharacter({ chaId: "g", name: "Party", type: "group", characters: [] });
        characterStore.addCharacter({ chaId: "p", name: "Party" });
        characterStore.addCharacter({ chaId: "g2", name: "Band", type: "group", characters: [] });
        await sync.flushResources();
        const id = (name: string) => call("risu-get-character-info", { id: name, fields: ["id"] });
        expect(await id("target")).toBe('{"id":"target"}');
        expect(await id("Party")).toBe('{"id":"p"}');
        expect(await id("Band")).toBe("Error: The id pointed to a group chat, not a character.");
    });
});

describe("nothing is written", () => {
    it("when the user denies the consent prompt, for every write tool", async () => {
        const { call, unchangedEach, characterStore, sync } = await boot();
        characterStore.updateCharacter("c", {
            globalLore: [lore("Town", "t")],
            customscript: [regex("a")],
            additionalAssets: [["img", "p", "png"]],
            triggerscript: [luaTrigger("-- old")],
        });
        await sync.flushResources();
        const writes: [string, Record<string, unknown>][] = [
            ["risu-set-character-info", { id: "c", data: { name: "Denied" } }],
            ["risu-set-character-lorebook", { id: "c", name: "Town", content: "x" }],
            ["risu-delete-character-lorebook", { id: "c", name: "Town" }],
            ["risu-set-character-regex-scripts", { id: "c", name: "a", out: "x" }],
            ["risu-delete-character-regex-scripts", { id: "c", name: "a" }],
            ["risu-delete-character-additional-assets", { id: "c", assetName: "img" }],
            ["risu-set-character-lua-script", { id: "c", code: "-- x" }],
        ];
        const answers = await unchangedEach(
            writes.map(([tool, args]) => () => {
                writer.confirm.mockResolvedValueOnce(false);
                return call(tool, args);
            }),
        );
        expect(answers).toEqual(writes.map(() => "Access denied by user."));
        expect(writer.confirm).toHaveBeenCalledTimes(writes.length);
    });

    it("when the entry, script, or asset does not exist, or the first trigger is not Lua", async () => {
        const { call, unchanged } = await boot();
        expect(await unchanged(() => call("risu-delete-character-lorebook", { id: "c", name: "nope" }))).toBe(
            'Error: Lorebook entry with name "nope" not found.',
        );
        expect(await unchanged(() => call("risu-delete-character-regex-scripts", { id: "c", name: "nope" }))).toBe(
            'Error: Regex script with name "nope" not found.',
        );
        expect(
            await unchanged(() => call("risu-delete-character-additional-assets", { id: "c", assetName: "nope" })),
        ).toBe('Error: Additional asset with name "nope" not found.');
        expect(await unchanged(() => call("risu-set-character-lua-script", { id: "c", code: "-- x" }))).toBe(
            "Error: User must first change the first trigger type to Lua manually.",
        );
    });

    it("when a field is unknown or inherited (constructor, toString, a parsed __proto__), even next to valid ones", async () => {
        const { call, unchangedEach } = await boot();
        const bad: Record<string, unknown>[] = [
            { name: "Changed", nope: 1 },
            { name: "Changed", constructor: "bad" },
            { toString: "t", description: "d" },
            JSON.parse('{"name":"Changed","__proto__":{"x":1}}'),
            { hasOwnProperty: 1 },
            { id: "other" },
        ];
        // Named before the calls, which receive the same objects.
        const expected = bad.map((data) => {
            const field = Object.keys(data).find((key) => !["name", "description"].includes(key));
            return `Error: Field ${field} does not exist on character c or it isn't allowed to be modified.`;
        });
        const answers = await unchangedEach(
            bad.map((data) => () => call("risu-set-character-info", { id: "c", data })),
        );
        expect(answers).toEqual(expected);
    });

    it.each([
        ["is missing", undefined],
        ["is null", null],
        ["is a number", 5],
        ["is an empty array", []],
    ])("when set-character-info's data %s", async (_, data) => {
        const { call, unchanged } = await boot();
        expect(await unchanged(() => call("risu-set-character-info", { id: "c", data }))).toMatch(/^Error: /);
    });

    it.each([
        ["name", [null, 5, { text: "x" }]],
        ["greeting", [null, 5, ["x"]]],
        ["description", [null, false, { text: "x" }]],
        ["replaceGlobalNote", [null, 0, ["x"]]],
        ["backgroundEmbedding", [null, true, { text: "x" }]],
        ["alternateGreetings", [null, "hello", { 0: "hello" }, ["hello", 5], [null]]],
    ] as [string, unknown[]][])(
        "when set-character-info's %s has the wrong type, before or after a valid field",
        async (field, values) => {
            const { call, unchangedEach } = await boot();
            const valid = field === "description" ? { name: "Changed" } : { description: "changed" };
            const patches = values.flatMap((value) => [
                { ...valid, [field]: value },
                { [field]: value, ...valid },
            ]);
            const answers = await unchangedEach(
                patches.map((data) => () => call("risu-set-character-info", { id: "c", data })),
            );
            expect(answers).toEqual(patches.map(() => expect.stringMatching(/^Error: /)));
        },
    );

    it("when a lorebook, regex or Lua argument does not fit the tool's schema, without a prompt", async () => {
        const { call, unchangedEach, characterStore, sync } = await boot();
        characterStore.updateCharacter("c", {
            globalLore: [lore("Town", "t", "town")],
            customscript: [regex("a")],
            triggerscript: [luaTrigger("-- old")],
        });
        await sync.flushResources();
        const bad = faultyCalls(
            "risu-set-character-lorebook",
            "risu-set-character-regex-scripts",
            "risu-set-character-lua-script",
        );
        const answers = await unchangedEach(
            bad.map(
                ([tool, , args]) =>
                    () =>
                        call(tool, { id: "c", ...args }),
            ),
        );
        expect(answers).toEqual(bad.map(([, name]) => expect.stringMatching(`^Error: Argument ${name} must be `)));
        expect(writer.confirm).not.toHaveBeenCalled();
    });

    it("when a value is not JSON data or the id names a group", async () => {
        const { call, unchanged, characterStore, sync } = await boot();
        expect(
            await unchanged(() =>
                call("risu-set-character-info", { id: "c", data: { name: "ok", description: () => 1 } }),
            ),
        ).toBe("Error: Field description must be a string.");
        characterStore.addCharacter({ chaId: "g", name: "Group", type: "group", characters: [] });
        await sync.flushResources();
        expect(await unchanged(() => call("risu-set-character-info", { id: "g", data: { name: "x" } }))).toBe(
            "Error: The id pointed to a group chat, not a character.",
        );
        expect(await unchanged(() => call("risu-set-character-info", { id: "nope", data: { name: "x" } }))).toBe(
            "Error: Character with ID nope not found.",
        );
        expect(writer.confirm).not.toHaveBeenCalled();
    });
});

describe("the consent gate", () => {
    it("builds the write from the record as it is after consent: a lorebook replaced while the prompt was open is patched", async () => {
        const { call, hold, characterStore, sync, saved } = await boot();
        characterStore.updateCharacter("c", { globalLore: [lore("Old", "o")] });
        const release = hold();
        const pending = call("risu-set-character-lorebook", { id: "c", name: "Added", content: "a" });
        expect(writer.confirm).toHaveBeenCalledTimes(1);
        characterStore.updateCharacter("c", { globalLore: [lore("Fresh", "f")] });
        release(true);
        expect(await pending).toBe('Successfully added lorebook entry "Added" to character C');
        await sync.flushResources();
        expect(saved().globalLore).toEqual([lore("Fresh", "f"), { ...lore("Added", "a"), bookVersion: 2 }]);
    });

    it("leaves no gap between the lookup after consent and the write", async () => {
        const { call, hold, characterStore, character, sync, saved } = await boot();
        characterStore.updateCharacter("c", { globalLore: [lore("Old", "o")] });
        const release = hold();
        const pending = call("risu-set-character-lorebook", { id: "c", name: "Added", content: "a" });
        let seenAtReplacement: unknown = null;
        // The probe: consent resolves, and a replacement is queued as the very next microtask. With
        // an await between the post-consent lookup and the write, the replacement ran in that gap and
        // the write carried the old list over it.
        release(true);
        queueMicrotask(() => {
            seenAtReplacement = plain(character("c").globalLore);
            characterStore.updateCharacter("c", { globalLore: [lore("Fresh", "f")] });
        });
        expect(await pending).toBe('Successfully added lorebook entry "Added" to character C');
        // The write had landed before the microtask ran, and the later replacement is what remains.
        expect(seenAtReplacement).toEqual([lore("Old", "o"), { ...lore("Added", "a"), bookVersion: 2 }]);
        expect(plain(character("c").globalLore)).toEqual([lore("Fresh", "f")]);
        await sync.flushResources();
        expect(saved().globalLore).toEqual([lore("Fresh", "f")]);
    });

    it("keeps the captured id as the target through a rename, a same-name character, and a selection change", async () => {
        const { call, hold, characterStore, selectionModule, sync, saved } = await boot();
        const release = hold();
        const pending = call("risu-set-character-info", { id: "C", data: { description: "by name" } });
        characterStore.updateCharacter("c", { name: "Zed" });
        const twin = characterStore.addCharacter({ chaId: "c2", name: "C" });
        selectionModule.selectCharacter(twin);
        release(true);
        expect(await pending).toBe("Successfully updated character Zed");
        await sync.flushResources();
        expect(saved("c")).toMatchObject({ name: "Zed", desc: "by name" });
        // The twin keeps its default description.
        expect(saved("c2").desc).toBe("");
        // The empty id resolves the selection at entry, not at consent.
        const releaseSelected = hold();
        const pendingSelected = call("risu-set-character-info", { id: "", data: { description: "was selected" } });
        selectionModule.selectCharacter("c");
        releaseSelected(true);
        expect(await pendingSelected).toBe("Successfully updated character C");
        await sync.flushResources();
        expect(saved("c2").desc).toBe("was selected");
        expect(saved("c").desc).toBe("by name");
    });

    it("answers not found for a character removed while the prompt was open, and recreates nothing", async () => {
        const { call, hold, characterStore, fake, characterList, sync } = await boot();
        const release = hold();
        const pending = call("risu-set-character-lorebook", { id: "c", name: "X", content: "x" });
        expect(characterStore.removeCharacter("c")).toBe(true);
        release(true);
        expect(await pending).toBe("Error: Character with ID c not found.");
        await sync.flushResources();
        expect(fake.record("characters", "c")).toBeNull();
        expect(characterList().some((entry: any) => entry.chaId === "c")).toBe(false);
    });

    it("refuses a character that became a group while the prompt was open", async () => {
        const { call, hold, character, unchanged, saved, sync } = await boot();
        const release = hold();
        const pending = call("risu-set-character-info", { id: "c", data: { name: "x" } });
        character("c").type = "group";
        // Every write of a character's own fields is saved, selected or not: the test's own change
        // reaches the server first, so the check below sees only the refusal.
        await sync.flushResources();
        expect(saved().type).toBe("group");
        expect(
            await unchanged(async () => {
                release(true);
                return pending;
            }),
        ).toBe("Error: The id pointed to a group chat, not a character.");
    });
});

describe("read tools", () => {
    it("excludes groups before counting and skipping characters in the tab's tool pages", async () => {
        const { call, characterStore, other, sync } = await boot();
        characterStore.addCharacter({ chaId: "g", name: "Group", type: "group", characters: ["c"] });
        const last = characterStore.addCharacter({ name: "Last" });
        await sync.flushResources();
        const list = async (count: number, offset: number) =>
            JSON.parse(await call("risu-list-characters", { count, offset }));

        expect(await list(3, 0)).toEqual([
            { id: "c", name: "C", type: "character" },
            { id: other, name: "Other", type: "character" },
            { id: last, name: "Last", type: "character" },
        ]);
        expect(await list(1, 2)).toEqual([{ id: last, name: "Last", type: "character" }]);
    });

    it("return the same shapes as before, with the default empty globalLore read as empty", async () => {
        const { call, characterStore, other, sync } = await boot();
        expect(await call("risu-list-character-lorebooks", { id: "c" })).toBe("[]");
        expect(await call("risu-get-character-lorebook", { id: "c", names: ["x"] })).toBe(
            'Error: Lorebook entries with names "x" not found.',
        );
        expect(await call("risu-get-character-regex-scripts", { id: "c" })).toBe("[]");
        expect(await call("risu-get-character-additional-assets", { id: "c" })).toBe("[]");
        expect(await call("risu-get-character-lua-script", { id: "c" })).toBe(
            "Error: This character does not contain a Lua trigger as the first trigger.",
        );
        characterStore.updateCharacter("c", {
            globalLore: [lore("Town", "t", "k1,k2"), { ...lore("", "unnamed"), alwaysActive: true }],
            customscript: [regex("a")],
            additionalAssets: [["img", "p", "png"]],
            triggerscript: [luaTrigger("print(1)")],
            firstMessage: "hi",
        });
        await sync.flushResources();
        expect(await call("risu-get-character-info", { id: "c", fields: ["id", "name", "greeting"] })).toBe(
            JSON.stringify({ id: "c", name: "C", greeting: "hi" }),
        );
        expect(await call("risu-get-character-info", { id: "c", fields: ["chats"] })).toBe(
            "Error: Field chats does not exist on character c or it isn't allowed to be accessed.",
        );
        expect(await call("risu-list-character-lorebooks", { id: "c", count: 1 })).toBe(
            JSON.stringify([{ alwaysActive: false, keys: "k1,k2", name: "Town" }]),
        );
        expect(JSON.parse(await call("risu-list-character-lorebooks", { id: "c", offset: 1 }))).toEqual([
            { alwaysActive: true, keys: "", name: expect.stringMatching(/^Unnamed /) },
        ]);
        expect(await call("risu-get-character-lorebook", { id: "c", names: ["Town"] })).toBe(
            JSON.stringify([{ alwaysActive: false, content: "t", keys: "k1,k2", name: "Town" }]),
        );
        expect(await call("risu-get-character-regex-scripts", { id: "c" })).toBe(JSON.stringify([regex("a")]));
        expect(await call("risu-get-character-additional-assets", { id: "c" })).toBe(
            JSON.stringify([{ name: "img", path: "p", ext: "png" }]),
        );
        expect(await call("risu-get-character-lua-script", { id: "c" })).toBe("print(1)");
        // Both characters carry the default `type` (the server's for `c`, the creation's for `Other`).
        expect(await call("risu-list-characters", {})).toBe(
            JSON.stringify([
                { id: "c", name: "C", type: "character" },
                { id: other, name: "Other", type: "character" },
            ]),
        );
        // A read asks for no consent.
        expect(writer.confirm).not.toHaveBeenCalled();
    });
});
