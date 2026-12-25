import { describe, expect, it, vi } from "vitest";
import type { character, loreBook } from "../../database.ts";
import type { RisuModule } from "../../modules.ts";
import type { RisuAccessCharacter, RisuAccessHost } from "./host.ts";
import { createRisuAccess } from "./index.ts";
import { ReadMemory } from "./reads.ts";

function setup(text: (index: number) => string = String) {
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
            return Array.from({ length: end - start }, (_, i) => ({ role: "user" as const, data: text(start + i) }));
        },
        updateCharacter: write,
        findModule: () => module,
        modules: () => [module],
        enabledModules: () => [],
        updateModule: write,
        reads: new ReadMemory(),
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

it("answers the chat history without the comments and hidden keys of its messages", async () => {
    const { call } = setup((index) => `${index}{{comment::note}}{{hidden_key::dragon}}!`);
    expect(JSON.parse(await call("risu-get-chat-history", { id: "c", count: 1 }))).toEqual([
        { type: "text", text: "User: 100!" },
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

/** One chat's tools over records that take each write. A test edits `records` as the user would. */
function editable() {
    const lists = () => ({
        lore: ["Town", "Forest"].map((comment): loreBook => ({
            comment,
            content: `${comment} text`,
            key: comment.toLowerCase(),
            secondkey: "",
            mode: "normal",
            insertorder: 100,
            selective: false,
            alwaysActive: false,
        })),
        regex: ["Bold", "Quote"].map((comment) => ({ comment, in: "a", out: "b", type: "editdisplay" })),
        trigger: [
            {
                comment: "",
                type: "start" as const,
                conditions: [],
                effect: [{ type: "triggerlua" as const, code: "-- old" }],
            },
        ],
    });
    const own = lists();
    const module = lists();
    const records = {
        character: {
            chaId: "c",
            name: "Mira",
            desc: "Guide",
            firstMessage: "Hello",
            alternateGreetings: ["Hi"],
            globalLore: own.lore,
            customscript: own.regex,
            triggerscript: own.trigger,
        } as unknown as character,
        module: {
            id: "m",
            name: "Maps",
            description: "Old",
            lorebook: module.lore,
            regex: module.regex,
            trigger: module.trigger,
        } as RisuModule,
        enabled: [] as string[],
    };
    const confirm = vi.fn(async (_tool: string, _action: string) => true);
    const access = createRisuAccess({
        getCharacter: () => records.character,
        findCharacter: () => records.character,
        characters: () => [records.character],
        currentMessages: async () => [],
        updateCharacter: (_id, patch) => {
            Object.assign(records.character, patch);
            return { ok: true };
        },
        findModule: () => records.module,
        modules: () => [records.module],
        enabledModules: () => records.enabled,
        updateModule: (id, patch, enabled) => {
            Object.assign(records.module, patch);
            if (enabled !== undefined) records.enabled = enabled ? [id] : [];
            return { ok: true };
        },
        reads: new ReadMemory(),
        confirm,
    });
    async function call(name: string, args: Record<string, unknown>) {
        const [reply] = await access.call(name, args);
        if (reply.type !== "text") throw new Error("Expected a text reply");
        return reply.text;
    }
    return { records, confirm, call };
}

type Editable = ReturnType<typeof editable>;
type Call = [tool: string, args: Record<string, unknown>];

describe("a field the user changed after the model read it", () => {
    const cases: [what: string, read: Call, edit: (records: Editable["records"]) => void, write: Call][] = [
        [
            "a character's description",
            ["risu-get-character-info", { id: "c" }],
            ({ character }) => (character.desc = "edited"),
            ["risu-set-character-info", { id: "c", data: { description: "model" } }],
        ],
        [
            "a character's name, read from the list",
            ["risu-list-characters", {}],
            ({ character }) => (character.name = "edited"),
            ["risu-set-character-info", { id: "c", data: { name: "model" } }],
        ],
        [
            "a character's alternate greetings",
            ["risu-get-character-info", { id: "c", fields: ["alternateGreetings"] }],
            ({ character }) => character.alternateGreetings.push("edited"),
            ["risu-set-character-info", { id: "c", data: { alternateGreetings: ["model"] } }],
        ],
        [
            "a character's global note that was missing",
            ["risu-get-character-info", { id: "c", fields: ["replaceGlobalNote"] }],
            ({ character }) => (character.replaceGlobalNote = "edited"),
            ["risu-set-character-info", { id: "c", data: { replaceGlobalNote: "model" } }],
        ],
        [
            "a character's lore text",
            ["risu-get-character-lorebook", { id: "c", names: ["Town"] }],
            ({ character }) => (character.globalLore[0].content = "edited"),
            ["risu-set-character-lorebook", { id: "c", name: "Town", content: "model" }],
        ],
        [
            "a character's lore keys, read from the list",
            ["risu-list-character-lorebooks", { id: "c" }],
            ({ character }) => (character.globalLore[0].key = "edited"),
            ["risu-set-character-lorebook", { id: "c", name: "Town", keys: ["model"] }],
        ],
        [
            "a character's lore entry that the model deletes",
            ["risu-get-character-lorebook", { id: "c", names: ["Town"] }],
            ({ character }) => (character.globalLore[0].content = "edited"),
            ["risu-delete-character-lorebook", { id: "c", name: "Town" }],
        ],
        [
            "a character's regex",
            ["risu-get-character-regex-scripts", { id: "c" }],
            ({ character }) => (character.customscript[0].out = "edited"),
            ["risu-set-character-regex-scripts", { id: "c", name: "Bold", out: "model" }],
        ],
        [
            "a character's regex that the model deletes",
            ["risu-get-character-regex-scripts", { id: "c" }],
            ({ character }) => (character.customscript[0].in = "edited"),
            ["risu-delete-character-regex-scripts", { id: "c", name: "Bold" }],
        ],
        [
            "a character's Lua script",
            ["risu-get-character-lua-script", { id: "c" }],
            ({ character }) => Object.assign(character.triggerscript[0].effect[0], { code: "-- edited" }),
            ["risu-set-character-lua-script", { id: "c", code: "-- model" }],
        ],
        [
            "a module's description, read from the list",
            ["risu-list-modules", {}],
            ({ module }) => (module.description = "edited"),
            ["risu-set-module-info", { id: "m", data: { description: "model" } }],
        ],
        [
            "a module's toggles that were missing",
            ["risu-get-module-info", { id: "m", fields: ["customModuleToggle"] }],
            ({ module }) => (module.customModuleToggle = "edited"),
            ["risu-set-module-info", { id: "m", data: { customModuleToggle: "model" } }],
        ],
        [
            "a module's enabled state",
            ["risu-get-module-info", { id: "m" }],
            (records) => (records.enabled = ["m"]),
            ["risu-set-module-info", { id: "m", data: { enabled: false } }],
        ],
        [
            "a module's lore text",
            ["risu-get-module-lorebook", { id: "m", names: ["Town"] }],
            ({ module }) => (module.lorebook![0].content = "edited"),
            ["risu-set-module-lorebook", { id: "m", name: "Town", content: "model" }],
        ],
        [
            "a module's lore switch, read from the list",
            ["risu-list-module-lorebooks", { id: "m" }],
            ({ module }) => (module.lorebook![0].alwaysActive = true),
            ["risu-set-module-lorebook", { id: "m", name: "Town", alwaysActive: false }],
        ],
        [
            "a module's lore entry that the model deletes",
            ["risu-get-module-lorebook", { id: "m", names: ["Town"] }],
            ({ module }) => (module.lorebook![0].content = "edited"),
            ["risu-delete-module-lorebook", { id: "m", name: "Town" }],
        ],
        [
            "a module's regex",
            ["risu-get-module-regex-scripts", { id: "m" }],
            ({ module }) => (module.regex![0].out = "edited"),
            ["risu-set-module-regex-script", { id: "m", name: "Bold", out: "model" }],
        ],
        [
            "a module's regex that the model deletes",
            ["risu-get-module-regex-scripts", { id: "m" }],
            ({ module }) => (module.regex![0].in = "edited"),
            ["risu-delete-module-regex-script", { id: "m", name: "Bold" }],
        ],
        [
            "a module's Lua script",
            ["risu-get-module-lua-script", { id: "m" }],
            ({ module }) => Object.assign(module.trigger![0].effect[0], { code: "-- edited" }),
            ["risu-set-module-lua-script", { id: "m", code: "-- model" }],
        ],
    ];

    it.each(cases)("is not replaced before the model reads it again: %s", async (_what, read, edit, write) => {
        const { records, confirm, call } = editable();
        expect(await call(...read)).not.toMatch(/^Error/);
        edit(records);
        const edited = structuredClone(records);
        expect(await call(...write)).toMatch(/^Error: .*read .*again/i);
        expect(records).toEqual(edited);
        expect(confirm).not.toHaveBeenCalled();

        await call(...read);
        expect(await call(...write)).toMatch(/^Successfully /);
        expect(records).not.toEqual(edited);
    });

    it("is refused with the advice to wait for the read, since the calls of one reply run before the model sees an answer", async () => {
        const { records, call } = editable();
        await call("risu-get-character-info", { id: "c" });
        records.character.desc = "edited";
        expect(await call("risu-set-character-info", { id: "c", data: { description: "model" } })).toMatch(
            /^Error: .*Read them again and wait for the answer, then repeat the call/,
        );
    });

    it("is not replaced when the change comes while the question is open", async () => {
        const { records, confirm, call } = editable();
        await call("risu-get-character-info", { id: "c" });
        confirm.mockImplementationOnce(async () => {
            records.character.desc = "edited";
            return true;
        });
        const write = { id: "c", data: { description: "model" } };
        expect(await call("risu-set-character-info", write)).toMatch(/^Error: .*description.*read .*again/i);
        expect(records.character.desc).toBe("edited");
    });

    it("does not stop a write to a field the model never read, to another field, or to another entry", async () => {
        const { records, call } = editable();
        await call("risu-get-character-info", { id: "c", fields: ["description"] });
        await call("risu-list-character-lorebooks", { id: "c" });
        records.character.firstMessage = "edited";
        records.character.globalLore[0].content = "edited";
        records.character.globalLore[1].key = "edited";
        for (const data of [{ description: "model" }, { greeting: "model" }]) {
            expect(await call("risu-set-character-info", { id: "c", data })).toMatch(/^Successfully /);
        }
        const lore = { id: "c", name: "Town", content: "model", keys: ["model"] };
        expect(await call("risu-set-character-lorebook", lore)).toMatch(/^Successfully /);
        expect(records.character.globalLore[0]).toMatchObject({ content: "model", key: "model" });
    });

    it("counts what the model wrote itself as read", async () => {
        const { records, call } = editable();
        const describe = (description: string) => call("risu-set-character-info", { id: "c", data: { description } });
        expect(await describe("one")).toMatch(/^Successfully /);
        expect(await describe("two")).toMatch(/^Successfully /);
        records.character.desc = "edited";
        expect(await describe("three")).toMatch(/^Error: .*read .*again/i);
        expect(records.character.desc).toBe("edited");
    });

    it.each([
        ["character lore entry", "character-lorebook", "content"],
        ["character regex", "character-regex-scripts", "out"],
        ["module lore entry", "module-lorebook", "content"],
        ["module regex", "module-regex-script", "out"],
    ])("follows a %s that the model adds, renames and deletes", async (_what, list, field) => {
        const { records, call } = editable();
        const id = list.startsWith("module") ? "m" : "c";
        const write = (name: string, args: Record<string, unknown>) => call(`risu-set-${list}`, { id, name, ...args });
        const add = async (name: string, newName: string) => {
            expect(await write(name, { [field]: "one" })).toMatch(/^Successfully added /);
            expect(await write(name, { newName })).toMatch(/^Successfully updated /);
        };
        await add("City", "Capital");
        expect(await write("Capital", { [field]: "two" })).toMatch(/^Successfully updated /);
        expect(await call(`risu-delete-${list}`, { id, name: "Capital" })).toMatch(/^Successfully deleted /);

        await add("Hut", "House");
        const { character, module } = records;
        const lists = [character.globalLore, character.customscript, module.lorebook!, module.regex!];
        const added = lists.flat().find((entry) => entry.comment === "House")!;
        Object.assign(added, { [field]: "edited" });
        expect(await write("House", { [field]: "two" })).toMatch(/^Error: .*read .*again/i);
        expect(await call(`risu-delete-${list}`, { id, name: "House" })).toMatch(/^Error: .*read .*again/i);
        expect(added).toMatchObject({ [field]: "edited" });
    });
});

describe("a set call with the name of an entry that is gone", () => {
    type Named = { comment: string };
    const lists: [what: string, read: Call, write: Call, entries: (records: Editable["records"]) => Named[]][] = [
        [
            "character lore entry",
            ["risu-get-character-lorebook", { id: "c", names: ["Town"] }],
            ["risu-set-character-lorebook", { id: "c", name: "Town", content: "model" }],
            ({ character }) => character.globalLore,
        ],
        [
            "character regex",
            ["risu-get-character-regex-scripts", { id: "c" }],
            ["risu-set-character-regex-scripts", { id: "c", name: "Bold", out: "model" }],
            ({ character }) => character.customscript,
        ],
        [
            "module lore entry",
            ["risu-list-module-lorebooks", { id: "m" }],
            ["risu-set-module-lorebook", { id: "m", name: "Town", content: "model" }],
            ({ module }) => module.lorebook!,
        ],
        [
            "module regex",
            ["risu-get-module-regex-scripts", { id: "m" }],
            ["risu-set-module-regex-script", { id: "m", name: "Bold", out: "model" }],
            ({ module }) => module.regex!,
        ],
    ];
    const refused = /^Error: .*renamed.*List the entries again/;

    it.each(lists)(
        "is refused once after the user renamed a %s the model read",
        async (_what, read, write, entries) => {
            const { records, confirm, call } = editable();
            await call(...read);
            entries(records)[0].comment = "Renamed";
            const renamed = structuredClone(records);
            expect(await call(...write)).toMatch(refused);
            expect(records).toEqual(renamed);
            expect(confirm).not.toHaveBeenCalled();

            // Repeated, the call does mean a new entry.
            expect(await call(...write)).toMatch(/^Successfully added /);
            expect(entries(records)).toHaveLength(3);
        },
    );

    it("is refused when the user renames the entry while the question is open", async () => {
        const { records, confirm, call } = editable();
        await call("risu-list-character-lorebooks", { id: "c" });
        confirm.mockImplementationOnce(async () => {
            records.character.globalLore[0].comment = "Renamed";
            return true;
        });
        const write = { id: "c", name: "Town", content: "model" };
        expect(await call("risu-set-character-lorebook", write)).toMatch(refused);
        expect(records.character.globalLore.map(({ content }) => content)).toEqual(["Town text", "Forest text"]);
    });

    it("is refused when an entry without a name, which goes by its text, was edited by the user or the model", async () => {
        const { records, call } = editable();
        const { globalLore, customscript } = records.character;
        globalLore[0].comment = customscript[0].comment = "";
        const [lore] = JSON.parse(await call("risu-list-character-lorebooks", { id: "c" }));
        const [script] = JSON.parse(await call("risu-get-character-regex-scripts", { id: "c" }));

        globalLore[0].content = "edited";
        const loreWrite = { id: "c", name: lore.name, content: "model" };
        expect(await call("risu-set-character-lorebook", loreWrite)).toMatch(refused);
        expect(records.character.globalLore.map(({ content }) => content)).toEqual(["edited", "Forest text"]);

        const write = (out: string) => call("risu-set-character-regex-scripts", { id: "c", name: script.comment, out });
        expect(await write("one")).toMatch(/^Successfully updated /);
        expect(await write("two")).toMatch(refused);
        expect(records.character.customscript.map(({ out }) => out)).toEqual(["one", "b"]);
    });

    it.each(lists)(
        "adds a new %s when the model deleted the old one or never read the name",
        async (_what, read, write) => {
            const { call } = editable();
            const [tool, { id, name, ...fields }] = write;
            await call(...read);
            expect(await call(tool.replace("-set-", "-delete-"), { id, name })).toMatch(/^Successfully deleted /);
            for (const free of [name, "New"]) {
                expect(await call(tool, { id, name: free, ...fields })).toMatch(/^Successfully added /);
            }
        },
    );
});

it("names the fields a call sets in the question, and only fields it can set", async () => {
    const { confirm, call } = editable();
    const asked = async (tool: string, args: Record<string, unknown>) => {
        confirm.mockClear();
        await call(tool, args);
        return confirm.mock.calls.map(([, action]) => action);
    };
    const info = { greeting: "g", description: "d" };
    expect(await asked("risu-set-character-info", { id: "c", data: info })).toEqual([
        "modify character (Mira) information: greeting, description",
    ]);
    expect(await asked("risu-set-character-info", { id: "c", data: { ...info, persona: "p" } })).toEqual([]);
    expect(await asked("risu-set-character-info", { id: "c", data: { ...info, name: null } })).toEqual([]);
    expect(await asked("risu-set-character-lorebook", { id: "c", name: "Town", content: "t", keys: [] })).toEqual([
        "add/modify character (Mira) global lorebook (Town): content, keys",
    ]);
    expect(await asked("risu-set-character-lorebook", { id: "c", name: "New" })).toEqual([
        "add/modify character (Mira) global lorebook (New)",
    ]);
    expect(await asked("risu-set-character-regex-scripts", { id: "c", name: "Bold", out: "o", flag: "g" })).toEqual([
        "add/modify character (Mira) regex script (Bold): out, flag",
    ]);
    expect(await asked("risu-set-module-info", { id: "m", data: { enabled: true, author: "x" } })).toEqual([
        "modify module (Maps) information: enabled",
    ]);
    expect(await asked("risu-set-module-info", { id: "m", data: { enabled: "yes" } })).toEqual([]);
    expect(await asked("risu-set-module-lorebook", { id: "m", name: "Town", newName: "City" })).toEqual([
        "add/modify module (Maps) lorebook (Town): newName",
    ]);
    expect(await asked("risu-set-module-regex-script", { id: "m", name: "Bold", in: "x" })).toEqual([
        "add/modify module (Maps) regex script (Bold): in",
    ]);
});
