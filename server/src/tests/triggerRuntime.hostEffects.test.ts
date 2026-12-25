// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { loreBook } from "../../../shared/database.ts";
import type { triggerEffect } from "../../../shared/triggers.ts";
import { observeTriggerWait } from "./triggerWait.ts";
import { ef, harness, out, say, setVar, texts, trig, v } from "./triggerRuntimeHarness.ts";

afterEach(() => {
    vi.restoreAllMocks();
});

describe("concurrent lore effects", () => {
    const entry = (key: string, id?: string): loreBook => ({
        key,
        id,
        comment: key,
        content: `before-${key}`,
        mode: "normal",
        insertorder: 100,
        alwaysActive: false,
        secondkey: "",
        selective: false,
    });
    const pause = () => out("v2GetAlertInput", "answer", { display: "pause", displayType: "value" });

    it("preserves another writer's lore edit and reorder while modifying the run's entry by id", async () => {
        const target = entry("target", "target-id");
        const other = entry("other", "other-id");
        const h = harness({
            char: { globalLore: [target, other] },
            triggers: [
                trig([
                    pause(),
                    ef("v2ModifyLorebook", { targetType: "value", target: "target", ...v("from-trigger") }),
                    out("v2GetLorebook", "after", { targetType: "value", target: "target" }),
                ]),
            ],
        });
        h.answers.push(async () => {
            h.stored.globalLore = [
                { ...other, content: "from-other-writer" },
                { ...target, alwaysActive: true },
            ];
            return "continue";
        });
        const result = await h.run();
        expect(h.stored.globalLore).toEqual([
            { ...other, content: "from-other-writer" },
            { ...target, content: "from-trigger", alwaysActive: true },
        ]);
        expect(result?.chat.scriptstate?.$after).toBe("from-trigger");
    });

    it.each(["set", "remove"])(
        "refuses a same-entry %s conflict without changing the trigger's local lore",
        async (operation) => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
            const target = entry("target", "target-id");
            const other = entry("other", "other-id");
            const h = harness({
                char: { globalLore: [target, other] },
                triggers: [
                    trig([
                        pause(),
                        operation === "set"
                            ? ef("v2ModifyLorebook", { targetType: "value", target: "target", ...v("stale") })
                            : ef("v2DeleteLorebookByIndex", { index: "0", indexType: "value" }),
                        out("v2GetLorebook", "after", { targetType: "value", target: "target" }),
                        out("v2GetLorebookCountNew", "count"),
                        // A distinct field and a distinct entry still have unchanged baselines.
                        ef("v2SetLorebookActivation", { index: "0", indexType: "value", value: true }),
                        ef("v2DeleteLorebookByIndex", { index: "1", indexType: "value" }),
                    ]),
                ],
            });
            h.answers.push(async () => {
                h.stored.globalLore = [{ ...target, content: "remote" }, other];
                return "continue";
            });
            const result = await h.run();
            expect(result?.chat.scriptstate).toMatchObject({ $after: "before-target", $count: "2" });
            expect(h.stored.globalLore).toEqual([{ ...target, content: "remote", alwaysActive: true }]);
            expect(warn).toHaveBeenCalledExactlyOnceWith(
                "[Trigger] The character or lore entry is gone or changed; the lore change was not saved",
            );
        },
    );

    it("leaves both stored lore entries alone when a duplicate id appears during a pause", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const target = entry("target", "target-id");
        const duplicate = entry("duplicate", target.id);
        const h = harness({
            char: { globalLore: [target] },
            triggers: [
                trig([
                    pause(),
                    ef("v2ModifyLorebook", { targetType: "value", target: "target", ...v("from-trigger") }),
                ]),
            ],
        });
        h.answers.push(async () => {
            h.stored.globalLore = [duplicate, target];
            return "continue";
        });
        await h.run();
        expect(h.stored.globalLore).toEqual([duplicate, target]);
        expect(h.characterPatches).toEqual([]);
    });

    it("appends a created lore entry to the current array after another writer appends", async () => {
        const original = entry("original");
        const concurrent = entry("concurrent", "new-id");
        const h = harness({
            char: { globalLore: [original] },
            triggers: [
                trig([
                    pause(),
                    ef("v2CreateLorebook", {
                        name: "created",
                        nameType: "value",
                        key: "created",
                        keyType: "value",
                        content: "from-trigger",
                        contentType: "value",
                        insertOrder: "7",
                        insertOrderType: "value",
                    }),
                    out("v2GetLorebookCountNew", "count"),
                ]),
            ],
        });
        h.answers.push(async () => {
            h.stored.globalLore = [original, concurrent];
            return "continue";
        });
        const result = await h.run();
        expect(h.stored.globalLore).toEqual([
            original,
            concurrent,
            {
                key: "created",
                comment: "created",
                content: "from-trigger",
                mode: "normal",
                insertorder: 7,
                alwaysActive: false,
                secondkey: "",
                selective: false,
            },
        ]);
        // Later effects see this run's own append, rather than rereading external edits.
        expect(result?.chat.scriptstate?.$count).toBe("2");
    });

    it("warns and refuses deletion of a legacy entry changed while the trigger waits", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const target = entry("legacy");
        const other = entry("other");
        const h = harness({
            char: { globalLore: [target, other] },
            triggers: [trig([pause(), ef("v2DeleteLorebookByIndex", { index: "0", indexType: "value" })])],
        });
        h.answers.push(async () => {
            h.stored.globalLore = [{ ...target, content: "newer-content" }, other];
            return "continue";
        });
        await h.run();
        expect(h.stored.globalLore).toEqual([{ ...target, content: "newer-content" }, other]);
        expect(h.characterPatches).toEqual([]);
        expect(warn).toHaveBeenCalledExactlyOnceWith(
            "[Trigger] The character or lore entry is gone or changed; the lore change was not saved",
        );
    });
});

describe("texts a person edits while a trigger waits", () => {
    type Harness = ReturnType<typeof harness>;
    /** Where the harness stores what each `v2Get…`/`v2Set…` pair reads and writes. */
    const texts: { field: string; key: string; at: (h: Harness) => Record<string, unknown> }[] = [
        { field: "CharacterDesc", key: "desc", at: (h) => h.stored as unknown as Record<string, unknown> },
        {
            field: "ReplaceGlobalNote",
            key: "replaceGlobalNote",
            at: (h) => h.stored as unknown as Record<string, unknown>,
        },
        { field: "PersonaDesc", key: "personaPrompt", at: (h) => h.state },
        { field: "AuthorNote", key: "note", at: (h) => h.live as unknown as Record<string, unknown> },
    ];
    const pause = () => out("v2GetAlertInput", "answer", { display: "pause", displayType: "value" });
    const read = (field: string) => out(`v2Get${field}`, "text");
    const append = (field: string, mark: string) => ef(`v2Set${field}`, v(`{{getvar::text}}${mark}`));

    it.each(texts)("keeps an edit of $key saved between the read and the write", async ({ field, key, at }) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const h = harness({ triggers: [trig([read(field), pause(), append(field, "+1"), append(field, "+2")])] });
        at(h)[key] = "before";
        h.answers.push(async () => {
            at(h)[key] = "edited";
            return "continue";
        });
        await h.run();
        expect(at(h)[key]).toBe("edited");
        expect(warn.mock.calls.map(([message]) => message)).toEqual([
            expect.stringMatching(/changed since/),
            expect.stringMatching(/changed since/),
        ]);
    });

    it.each(texts)("still sets $key without having read it", async ({ field, key, at }) => {
        const h = harness({ triggers: [trig([pause(), ef(`v2Set${field}`, v("reset"))])] });
        h.answers.push(async () => {
            at(h)[key] = "edited";
            return "continue";
        });
        await h.run();
        expect(at(h)[key]).toBe("reset");
    });

    it.each(texts)("adds to $key again after its own write and a nested trigger's", async ({ field, key, at }) => {
        const h = harness({
            triggers: [
                trig([
                    read(field),
                    append(field, "+1"),
                    pause(),
                    read(field),
                    append(field, "+2"),
                    ef("v2RunTrigger", { target: "inner" }),
                    append(field, "+3"),
                ]),
                trig([ef(`v2Set${field}`, v("inner"))], { comment: "inner" }),
            ],
        });
        at(h)[key] = "before";
        h.answers.push("continue");
        await h.run();
        expect(at(h)[key]).toBe("before+1+3");
    });
});

describe("an index without a number", () => {
    const entry = (key: string): loreBook => ({
        key,
        comment: key,
        content: `content-${key}`,
        mode: "normal",
        insertorder: 100,
        alwaysActive: false,
        secondkey: "",
        selective: false,
    });
    /** Looks for a number in a text without one, which leaves `idx` blank. */
    const extract = out("v2ExtractRegex", "idx", {
        ...v("no number here"),
        regex: "\\d+",
        regexType: "value",
        flags: "",
        flagsType: "value",
        result: "$&",
        resultType: "value",
    });
    const slots = Object.fromEntries(
        ["name", "key", "content", "insertOrder"].flatMap((name) => [
            [name, "7"],
            [`${name}Type`, "value"],
        ]),
    );

    it.each([
        ["v2ModifyChat", "index", v("rewritten")],
        ["v2CutChat", "start", { end: "1", endType: "value" }],
        ["v2CutChat", "end", { start: "0", startType: "value" }],
        ["v2ModifyLorebookByIndex", "index", slots],
        ["v2DeleteLorebookByIndex", "index", {}],
        ["v2SetLorebookActivation", "index", { value: true }],
        ["v2SetLorebookAlwaysActive", "index", { value: true }],
        ["v2SetArrayVar", "index", { var: "list", ...v("c") }],
        ["v2SpliceArrayVar", "start", { var: "list", item: "c", itemType: "value" }],
        ["v2RemoveIndexFromArrayVar", "index", { var: "list" }],
    ])("%s changes nothing at a blank variable or macro as its %s", async (type, field, fields) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        for (const [from, text] of Object.entries({ var: "idx", value: "{{getvar::idx}}" })) {
            const globalLore = [entry("first"), entry("second")];
            const h = harness({
                char: { globalLore },
                chat: { scriptstate: { $list: '["a","b"]' } },
                triggers: [trig([extract, ef(type, { ...fields, [field]: text, [`${field}Type`]: from })])],
            });
            const result = await h.run();
            expect(texts(result?.chat), from).toEqual(["char:greeting", "user:hi there"]);
            expect(h.stored.globalLore, from).toEqual(globalLore);
            expect(result?.chat.scriptstate, from).toEqual({ $list: '["a","b"]', $idx: "" });
        }
        expect(warn).toHaveBeenCalledTimes(2);
    });

    it.each([
        ["v2SetRequestState", "rewritten"],
        ["v2SetRequestStateRole", "system"],
    ])("%s keeps the request and the trigger's other edits", async (type, value) => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const h = harness({
            triggers: [
                trig(
                    [
                        extract,
                        ef("v2SetRequestState", { index: "1", indexType: "value", ...v("edited") }),
                        ef(type, { index: "idx", indexType: "var", ...v(value) }),
                    ],
                    { type: "request" },
                ),
            ],
        });
        const messages = ["first", "second"].map((content) => ({ role: "user", content }));
        const result = await h.run("request", { displayMode: true, displayData: JSON.stringify(messages) });
        expect(JSON.parse(result?.displayData as string)).toEqual([messages[0], { role: "user", content: "edited" }]);
    });

    it("still means the first entry when the field was left blank, and to an effect that only reads", async () => {
        const h = harness({
            char: { globalLore: [entry("first"), entry("second")] },
            triggers: [
                trig([
                    extract,
                    out("v2GetMessageAtIndex", "message", { index: "idx", indexType: "var" }),
                    out("v2GetLorebookByIndex", "lore", { index: "idx", indexType: "var" }),
                    ef("v2ModifyChat", { index: "", indexType: "value", ...v("edited") }),
                    ef("v2DeleteLorebookByIndex", { index: "", indexType: "value" }),
                ]),
            ],
        });
        const result = await h.run();
        expect(result?.chat.scriptstate).toMatchObject({ $message: "greeting", $lore: "content-first" });
        expect(texts(result?.chat)).toEqual(["char:edited", "user:hi there"]);
        expect(h.stored.globalLore.map((lore) => lore.key)).toEqual(["second"]);
    });

    it.each([
        ["nothing at a blank variable as its key", { target: "idx", targetType: "var" }, "content-"],
        ["nothing at a blank macro as its key", { target: "{{getvar::idx}}", targetType: "value" }, "content-"],
        ["the entry without a key when the field was left blank", { target: "", targetType: "value" }, "rewritten"],
    ])("v2ModifyLorebook changes %s", async (_, target, content) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const h = harness({
            char: { globalLore: [entry("first"), entry("")] },
            triggers: [trig([extract, ef("v2ModifyLorebook", { ...target, ...v("rewritten") })])],
        });
        await h.run();
        expect(h.stored.globalLore.map((lore) => lore.content)).toEqual(["content-first", content]);
        expect(warn).toHaveBeenCalledTimes(target.target ? 1 : 0);
    });

    /** The variable `out` after `effect`, with `idx` holding `idx`. */
    const outOf = async (idx: string, effect: triggerEffect) => {
        const globalLore = [{ ...entry("first"), comment: "The first" }, entry("")];
        const h = harness({ char: { globalLore }, triggers: [trig([setVar("idx", "=", idx), effect])] });
        return (await h.run())?.chat.scriptstate?.$out;
    };

    it.each([
        ["v2GetLorebookIndexViaName", "name", "-1", "1"],
        ["v2GetLorebook", "target", "null", "content-"],
    ])("%s finds nothing by a key that a variable or macro leaves blank", async (type, field, nothing, blankField) => {
        const lookup = (text: string, from: string) => out(type, "out", { [field]: text, [`${field}Type`]: from });
        for (const idx of ["", " "]) {
            expect(await outOf(idx, lookup("idx", "var"))).toBe(nothing);
            expect(await outOf(idx, lookup("{{getvar::idx}}", "value"))).toBe(nothing);
        }
        // The author left the field itself blank.
        expect(await outOf("", lookup("", "value"))).toBe(blankField);
    });

    it("v2GetLorebookByName lists every entry for a blank name, as a card's empty search box expects", async () => {
        const lookup = (name: string, nameType: string) => out("v2GetLorebookByName", "out", { name, nameType });
        for (const [name, nameType] of [
            ["idx", "var"],
            ["{{getvar::idx}}", "value"],
            ["", "value"],
        ]) {
            expect(await outOf("", lookup(name, nameType))).toBe("[0,1]");
        }
    });

    it("v2SetCharAt changes no letter at a place that a variable or macro leaves blank", async () => {
        const set = (index: string, indexType: string) =>
            out("v2SetCharAt", "out", { source: "abc", sourceType: "value", index, indexType, ...v("X") });
        expect(await outOf("", set("idx", "var"))).toBe("abc");
        expect(await outOf("", set("{{getvar::idx}}", "value"))).toBe("abc");
        expect(await outOf("", set("", "value"))).toBe("Xbc");
        expect(await outOf("1", set("idx", "var"))).toBe("aXc");
    });
});

describe("chat, character, persona, and UI effects", () => {
    it("edits the working copy: cut, modify, impersonate, and the message reads", async () => {
        const h = harness({
            triggers: [
                trig([
                    out("v2GetMessageCount", "count"),
                    out("v2GetLastMessage", "last"),
                    out("v2GetMessageAtIndex", "at0", { index: "0", indexType: "value" }),
                    out("v2GetMessageAtIndex", "at9", { index: "9", indexType: "value" }),
                    out("v2GetLastUserMessage", "lastUser"),
                    out("v2GetLastCharMessage", "lastChar"),
                    out("v2GetFirstMessage", "first"),
                    out("v2GetAuthorNote", "note0"),
                    say("user", "third"),
                    ef("v2ModifyChat", { index: "0", indexType: "value", ...v("edited") }),
                    ef("v2ModifyChat", { index: "9", indexType: "value", ...v("nowhere") }),
                    ef("v2CutChat", { start: "1", startType: "value", end: "nan", endType: "value" }),
                    ef("v2SetAuthorNote", v("note!")),
                    out("v2GetAuthorNote", "note1"),
                ]),
            ],
            chat: { fmIndex: 1 },
        });
        const result = await h.run();
        expect(texts(result?.chat)).toEqual(["user:hi there", "user:third"]);
        expect(result?.chat.scriptstate).toMatchObject({
            $count: "2",
            $last: "hi there",
            $at0: "greeting",
            $at9: "null",
            $lastUser: "hi there",
            $lastChar: "greeting",
            $first: "alt1",
            $note0: "",
            $note1: "note!",
        });
        expect(result?.chat.note).toBe("note!");
        expect(h.metaWrites).toEqual([{ note: "note!" }]);
        // The stored chat is untouched by the copy's edits: only the immediate writes landed.
        expect(texts(h.live)).toEqual(["char:greeting", "user:hi there"]);
    });

    it("v2GetFirstMessage reads a missing or out-of-range greeting index as the main first message", async () => {
        for (const fmIndex of [2, 9, -2, undefined]) {
            const h = harness({ triggers: [trig([out("v2GetFirstMessage", "first")])], chat: { fmIndex } });
            expect((await h.run())?.chat.scriptstate, String(fmIndex)).toMatchObject({ $first: "first" });
        }
    });

    it("deprecated lore effects read and write object fields without adding numeric properties", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const entries = ["first", "target"].map((key) => ({
            key,
            comment: `comment-${key}`,
            content: `content-${key}`,
            mode: "normal" as const,
            insertorder: 5,
            alwaysActive: false,
            secondkey: "",
            selective: false,
        }));
        const h = harness({
            char: { globalLore: entries },
            triggers: [
                trig([
                    out("v2GetLorebook", "before", { targetType: "value", target: "target" }),
                    ef("v2ModifyLorebook", { targetType: "value", target: "target", ...v("updated") }),
                    out("v2GetLorebook", "after", { targetType: "value", target: "target" }),
                    out("v2GetLorebookEntry", "indexed", { indexType: "value", index: "1" }),
                    out("v2GetLorebookIndexViaName", "index", { nameType: "value", name: "target" }),
                    ef("v2SetLorebookActivation", { indexType: "var", index: "index", value: true }),
                    out("v2GetLorebook", "missing", { targetType: "value", target: "missing" }),
                    out("v2GetLorebookIndexViaName", "missingIndex", { nameType: "value", name: "missing" }),
                    out("v2GetLorebookEntry", "badIndex", { indexType: "value", index: "8" }),
                    out("v2GetLorebookEntry", "nanIndex", { indexType: "value", index: "NaN" }),
                    ...["-1", "1.5", "NaN", "8"].map((index) =>
                        ef("v2SetLorebookActivation", { indexType: "value", index, value: false }),
                    ),
                ]),
            ],
        });

        expect((await h.run())?.chat.scriptstate).toMatchObject({
            $before: "content-target",
            $after: "updated",
            $indexed: "updated",
            $index: "1",
            $missing: "null",
            $missingIndex: "-1",
            $badIndex: "null",
            $nanIndex: "content-first",
        });
        expect(h.stored.globalLore).toEqual([entries[0], { ...entries[1], content: "updated", alwaysActive: true }]);
        for (const entry of h.stored.globalLore) {
            for (const key of ["0", "1", "2"]) expect(Object.hasOwn(entry, key)).toBe(false);
        }
    });

    it("writes the character effects one field at a time on the copy's character, and goes on with a warning when it is gone", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const loreFields = (name: string, content: string, insertOrder = "5") => ({
            name,
            nameType: "value",
            key: "k-" + name,
            keyType: "value",
            content,
            contentType: "value",
            insertOrder,
            insertOrderType: "value",
        });
        const h = harness({
            triggers: [
                trig([
                    ef("v2SetCharacterDesc", v("desc1")),
                    out("v2GetCharacterDesc", "d"),
                    ef("v2SetReplaceGlobalNote", v("gn")),
                    out("v2GetReplaceGlobalNote", "gn"),
                    ef("v2CreateLorebook", loreFields("L1", "c1")),
                    ef("v2CreateLorebook", loreFields("L2", "c2", "nan")),
                    ef("v2ModifyLorebookByIndex", {
                        index: "1",
                        indexType: "value",
                        name: "{{slot}}-mod",
                        nameType: "value",
                        key: "{{slot}}",
                        keyType: "value",
                        content: "{{slot}}!",
                        contentType: "value",
                        insertOrder: "{{slot}}",
                        insertOrderType: "value",
                    }),
                    ef("v2SetLorebookAlwaysActive", { index: "0", indexType: "value", value: true }),
                    ef("v2SetLorebookAlwaysActive", { index: "7", indexType: "value", value: true }),
                    out("v2GetAllLorebooks", "all"),
                    out("v2GetLorebookByIndex", "by1", { index: "1", indexType: "value" }),
                    out("v2GetLorebookByIndex", "by9", { index: "9", indexType: "value" }),
                    out("v2GetLorebookCountNew", "n"),
                    ef("v2DeleteLorebookByIndex", { index: "0", indexType: "value" }),
                    ef("v2DeleteLorebookByIndex", { index: "9", indexType: "value" }),
                    out("v2GetLorebookCountNew", "n2"),
                ]),
            ],
        });
        const result = await h.run();
        expect(result?.chat.scriptstate).toMatchObject({
            $d: "desc1",
            $gn: "gn",
            $all: '["c1","c2!"]',
            $by1: "c2!",
            $by9: "null",
            $n: "2",
            $n2: "1",
        });
        // Two creates, the modify, one activation (the out-of-range one warns and writes nothing),
        // one delete (the out-of-range one writes nothing).
        expect(h.characterPatches.map((patch) => Object.keys(patch))).toEqual([
            ["desc"],
            ["replaceGlobalNote"],
            ["globalLore"],
            ["globalLore"],
            ["globalLore"],
            ["globalLore"],
            ["globalLore"],
        ]);
        expect(h.stored.globalLore).toEqual([
            {
                key: "k-L2",
                comment: "L2-mod",
                content: "c2!",
                mode: "normal",
                insertorder: 100,
                alwaysActive: false,
                secondkey: "",
                selective: false,
            },
        ]);
        expect(h.stored.globalLore.at(0)?.insertorder).toBe(100); // "{{slot}}" of the NaN-defaulted 100
        expect(h.characterPatches[2]).toEqual({
            globalLore: [
                {
                    key: "k-L1",
                    comment: "L1",
                    content: "c1",
                    mode: "normal",
                    insertorder: 5,
                    alwaysActive: false,
                    secondkey: "",
                    selective: false,
                },
            ],
        });

        const gone = harness({ triggers: [trig([ef("v2SetCharacterDesc", v("x")), out("v2GetCharacterDesc", "d")])] });
        gone.state.characterGone = true;
        expect((await gone.run())?.chat.scriptstate).toEqual({ $d: "x" });
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/character is gone/));
    });

    it("writes the persona description to the job's effective persona and reads it as stored; none or a gone persona warns", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const h = harness({
            triggers: [trig([ef("v2SetPersonaDesc", v("new prompt")), out("v2GetPersonaDesc", "p")])],
            effectivePersonaId: "bound",
        });
        expect((await h.run())?.chat.scriptstate).toEqual({ $p: "new prompt" });
        expect(h.personaWrites).toEqual([["bound", "new prompt"]]);

        // Without a stored persona the getter answers the prompt the job was loaded with.
        const triggers = [trig([ef("v2SetPersonaDesc", v("x")), out("v2GetPersonaDesc", "p")])];
        const none = harness({ triggers, effectivePersonaId: null });
        expect((await none.run())?.chat.scriptstate).toEqual({ $p: "selected persona" });
        const gone = harness({ triggers });
        gone.state.personaGone = true;
        expect((await gone.run())?.chat.scriptstate).toEqual({ $p: "selected persona" });
        expect(none.personaWrites).toEqual([]);
        expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
            expect.stringMatching(/No persona is selected/),
            expect.stringMatching(/persona is gone/),
        ]);
    });

    it("turns alerts into notices and questions, GUI updates into notices, and a chat update into a reloadChat of the stored message", async () => {
        const h = harness({
            triggers: [
                trig([
                    ef("v2ShowAlert", v("hello {{getvar::dv}}")),
                    out("v2GetAlertInput", "name", { display: "Name?", displayType: "value" }),
                    out("v2GetAlertSelect", "pick", { display: "Pick", displayType: "value", ...v("a|b|c") }),
                    ef("v2UpdateGUI"),
                    ef("v2UpdateChatAt", { index: 1 }),
                    ef("v2UpdateChatAt", { index: 9 }),
                    ef("v2ConsoleLog", { source: "logged", sourceType: "value" }),
                ]),
            ],
        });
        // `v2ConsoleLog` prints at the debug level (`RISU_LOG_LEVEL=debug`).
        const log = vi.spyOn(console, "debug").mockImplementation(() => {});
        h.answers.push("Ada", "b");
        const result = await h.run();
        expect(result?.chat.scriptstate).toEqual({ $name: "Ada", $pick: "b" });
        expect(h.questions).toEqual([
            { kind: "alertInput", payload: { message: "Name?" } },
            { kind: "alertSelect", payload: { options: ["a", "b", "c"], display: "Pick" } },
        ]);
        expect(h.notices).toEqual([
            { kind: "alertNormal", payload: { message: "hello null" } },
            { kind: "updateGUI", payload: {} },
            { kind: "reloadChat", payload: { chaId: "c", chatId: "k", messageId: "m2" } },
            // The run changed variables: one more updateGUI at its end.
            { kind: "updateGUI", payload: {} },
        ]);
        expect(log).toHaveBeenCalledWith("[Trigger]", "logged");
    });

    it("runs v2ImgGen, v2RunLLM (with its model and the ChatML body), v2CheckSimilarity, and v2SendAIprompt with lowLevelAccess", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const h = harness({
            triggers: [
                trig([
                    out("v2ImgGen", "img", { ...v("a cat"), negValue: "dogs", negValueType: "value" }),
                    out("v2RunLLM", "llm", {
                        ...v("<|im_start|>system<|im_sep|>be brief<|im_end|><|im_start|>user<|im_sep|>hi<|im_end|>"),
                        model: "submodel",
                        streaming: true,
                    }),
                    out("v2CheckSimilarity", "sim", { source: "a", sourceType: "value", ...v("b§c") }),
                    ef("v2SendAIprompt"),
                ]),
            ],
        });
        const result = await h.run();
        expect(result?.sendAIprompt).toBe(true);
        // The similarity search gets the source and the value split on `§`; its ranking is joined with `§`.
        expect(result?.chat.scriptstate).toEqual({ $img: "{{inlay::inlay-1}}", $llm: "llm said", $sim: "c§b" });
        expect(h.similarities).toEqual([{ source: "a", values: ["b", "c"] }]);
        expect(h.images).toEqual([{ prompt: "a cat", negative: "dogs", characterId: "c" }]);
        expect(h.requests).toHaveLength(1);
        expect(h.requests[0].mode).toBe("submodel");
        expect(h.requests[0].arg).toMatchObject({
            formated: [
                { role: "system", content: "be brief" },
                { role: "user", content: "hi" },
            ],
            useStreaming: true,
            noMultiGen: true,
            chatRef: { chaId: "c", chatId: "k" },
        });

        // A failed image and a failed request write "null"; a plain prompt is one user message.
        const failing = harness({
            triggers: [
                trig([
                    out("v2ImgGen", "img", { ...v("p"), negValue: "", negValueType: "value" }),
                    out("v2RunLLM", "llm", { ...v("plain"), model: "model" }),
                ]),
            ],
        });
        failing.state.imageAnswer = null;
        failing.state.requestAnswer = { type: "fail", result: "nope" };
        expect((await failing.run())?.chat.scriptstate).toEqual({ $img: "null", $llm: "null" });
        expect(failing.requests[0].arg.formated).toEqual([{ role: "user", content: "plain" }]);

        // A streaming answer is collected to its last snapshot.
        const streaming = harness({ triggers: [trig([out("v2RunLLM", "llm", { ...v("p"), model: "model" })])] });
        streaming.state.requestAnswer = {
            type: "streaming",
            result: new ReadableStream({
                start(controller) {
                    controller.enqueue({ "0": "par" });
                    controller.enqueue({ "0": "partial answer" });
                    controller.close();
                },
            }),
        };
        expect((await streaming.run())?.chat.scriptstate).toEqual({ $llm: "partial answer" });
    });

    it("writes null and goes on when a streamed answer breaks off, as for a failed request, but ends with the run", async () => {
        const asking = (onRead: () => void = () => {}) => {
            const h = harness({
                triggers: [
                    trig([
                        out("v2RunLLM", "llm", { ...v("p"), model: "model", streaming: true }),
                        setVar("after", "=", "1"),
                    ]),
                ],
            });
            h.state.requestAnswer = {
                type: "streaming",
                result: new ReadableStream({
                    pull(controller) {
                        onRead();
                        controller.error(new Error("connection reset"));
                    },
                }),
            };
            return h;
        };
        expect((await asking().run())?.chat.scriptstate).toEqual({ $llm: "null", $after: "1" });

        const stopped = asking(() => stopped.controller.abort(new Error("stop")));
        await expect(stopped.run()).rejects.toThrow();
        expect(stopped.metaWrites).toEqual([]);
    });

    it("adds system prompts, counts their tokens at the end, and stops prompt sending", async () => {
        const h = harness({
            triggers: [
                trig([
                    ef("v2SystemPrompt", { location: "start", ...v("S") }),
                    ef("v2SystemPrompt", { location: "promptend", ...v("PE") }),
                    ef("v2StopPromptSending"),
                ]),
            ],
        });
        const result = await h.run();
        expect(result?.additonalSysPrompt).toEqual({ start: "S\n\n", historyend: "", promptend: "PE\n\n" });
        expect(result?.tokens).toBe(7);
        expect(result?.stopSending).toBe(true);
        expect(h.trace.filter((entry) => entry.startsWith("tokens:"))).toEqual(["tokens:S\n\n", "tokens:PE\n\n"]);
    });

    it.each([
        { name: "granted contributors", parentAccess: true, childAccess: true, prefix: "", remoteAccess: true },
        { name: "ungranted child", parentAccess: true, childAccess: false, prefix: "", remoteAccess: false },
        { name: "ungranted parent", parentAccess: false, childAccess: true, prefix: "", remoteAccess: false },
        { name: "unknown origin", parentAccess: true, childAccess: true, prefix: "outside\n\n", remoteAccess: false },
    ])(
        "keeps mixed or unknown system-prompt provenance local across nested runs ($name)",
        async ({ parentAccess, childAccess, prefix, remoteAccess }) => {
            const h = harness({
                char: { lowLevelAccess: parentAccess },
                triggers: [
                    trig([
                        ef("v2SystemPrompt", { location: "start", ...v("parent") }),
                        ef("v2RunTrigger", { target: "child" }),
                        ef("v2SystemPrompt", { location: "promptend", ...v("separate") }),
                    ]),
                ],
                moduleTriggers: [
                    trig([ef("v2SystemPrompt", { location: "start", ...v("child") })], {
                        comment: "child",
                        lowLevelAccess: childAccess,
                    }),
                ],
            });
            const counts = vi.spyOn(h.services, "tokenize");
            const result = await h.run("manual", {
                additonalSysPrompt: { start: prefix, historyend: "", promptend: "" },
            });

            const start = `${prefix}parent\n\nchild\n\n`;
            expect(result?.additonalSysPrompt).toEqual({ start, historyend: "", promptend: "separate\n\n" });
            expect(result?.tokens).toBe(start.length + "separate\n\n".length);
            // Both the nested and outer counts must retain every contributor's permission.
            expect(counts.mock.calls.filter(([text]) => text === start)).toEqual([
                [start, remoteAccess],
                [start, remoteAccess],
            ]);
            expect(counts).toHaveBeenCalledWith("separate\n\n", parentAccess);
            expect(counts).toHaveBeenCalledTimes(3);
        },
    );

    it.each(["{{setvar::x::1}}", "{{return::/echo example}}"])(
        "continues past a literal /multisend without evaluating %s or dispatching it",
        async (argument) => {
            const line = `/multisend ${argument}`;
            const h = harness({ triggers: [trig([ef("v2Command", v(line)), setVar("next", "=", "ran")])] });
            const result = await h.run();
            expect(h.trace).not.toContain(`parse:${line}`);
            expect(h.commands).toEqual([]);
            expect(result?.chat.scriptstate).toEqual({ $next: "ran" });
        },
    );

    it("resolves a variable command and evaluates a pipeline before dispatching their retired segments", async () => {
        const h = harness({
            chat: { scriptstate: { $line: "/multisend from variable" } },
            cbs: { key: "line", first: "a", last: "b" },
            triggers: [
                trig([
                    ef("v2Command", { valueType: "var", value: "{{key}}" }),
                    ef("v2Command", v("/echo {{first}}|/multisend {{last}}")),
                ]),
            ],
        });
        await h.run();
        expect(h.commands).toEqual(["/multisend from variable", "/echo a|/multisend b"]);
    });

    it("runs v2Command with the CBS'd line through the job's executor and v2Wait as an abortable sleep", async () => {
        const seconds = 37;
        const wait = observeTriggerWait(seconds);
        const h = harness({
            triggers: [
                trig([ef("v2Command", v("/echo {{getvar::dv}}")), ef("v2Wait", v("0.01")), say("char", "after")]),
            ],
        });
        const completed = h.run();
        await vi.advanceTimersByTimeAsync(10);
        expect(texts((await completed)?.chat).at(-1)).toBe("char:after");
        expect(h.commands).toEqual(["/echo null"]);

        // The sleep ends with the signal's own reason (the runner lets an abort escape as it is).
        const waiting = harness({ triggers: [trig([ef("v2Wait", v(String(seconds))), say("char", "never")])] });
        const run = waiting.run();
        await wait.entered(run);
        const reason = new Error("stop");
        waiting.controller.abort(reason);
        expect(wait.cancelled(), "Aborting v2Wait should clear its sleep timer").toBe(true);
        await expect(run).rejects.toBe(reason);
        expect(waiting.commands).toEqual([]);
    });
});
