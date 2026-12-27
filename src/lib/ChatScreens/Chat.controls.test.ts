// @vitest-environment happy-dom
import * as chatStore from "src/ts/storage/chatStore.svelte";
import * as serverAuth from "src/ts/storage/serverAuth";
import { StoreBackedServer } from "src/ts/storage/tests/storeBackedServer";
import { chatWindowFixture } from "src/ts/storage/tests/chatWindowFixture";
import { flushSync, mount, unmount, type Component, type ComponentProps } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { ArrowLeft, ArrowRight, Copy, Eye, GitBranch, Languages, Pencil, TrashIcon } from "@lucide/svelte";
import type { Chat as ChatRecord, StreamingDisplayOptimizationMode } from "../../../shared/database.ts";
import { textHash } from "../../../shared/textHash.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { createTranslatorPreset } from "../../../shared/translatorPresets.ts";

vi.mock("src/ts/alert", async (importOriginal) => {
    const { alertWait, alertClear } = await importOriginal<typeof import("src/ts/alert")>();
    return (await import("src/ts/tests/alertMock")).createAlertMock({ alertWait, alertClear });
});
vi.mock("src/ts/process/serverCommands", async () =>
    (await import("src/ts/process/tests/serverCommandsMock")).createServerCommandsMock(),
);
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock(),
);

import { language } from "src/lang";
import { alertConfirm, alertError, alertNormal } from "src/ts/alert";
import * as parser from "src/ts/parser/parser.svelte";
import * as globalApi from "src/ts/globalApi.svelte";
import { styleServers } from "src/ts/plugins/apiV3/pluginGuardedWrites";
import { addCharacter, characterList, updateCharacter } from "src/ts/storage/characterStore.svelte";
import { acceptRemoteChat, findChat, selectChat, setChatMeta } from "src/ts/storage/chatStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import {
    alertStore,
    createSimpleCharacter,
    popupStore,
    ReloadGUIPointer,
    ReloadChatPointer,
} from "src/ts/stores.svelte";
import * as storedTranslation from "src/ts/translator/storedTranslation.svelte";
import * as requests from "src/ts/process/request/request";
import { LLMCacheStorage, llmTranslationCacheKey, readLLMCacheEntry } from "src/ts/translator/translator";
import PopupList from "../UI/PopupList.svelte";
import Chat from "./Chat.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";

const ref = { chaId: "owner", chatId: "chat" };
const message = "A complete sentence.";

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
let target: HTMLDivElement;
let instance: ReturnType<typeof mount>;
let rowMounted = false;

beforeEach(() => {
    vi.useFakeTimers();
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: ref.chaId,
                type: "character",
                name: "Owner",
                image: "",
                firstMessage: "Hello",
                customscript: [],
                emotionImages: [],
                additionalAssets: [],
                triggerscript: [],
                chats: [
                    {
                        id: ref.chatId,
                        name: "Chat",
                        note: "",
                        localLore: [],
                        autoTranslate: false,
                        message: [
                            {
                                role: "char",
                                chatId: "message",
                                data: message,
                                translation: {
                                    text: "번역",
                                    sourceHash: translationSourceHash(message),
                                    targetLanguage: "ko",
                                    translatedAt: 1,
                                },
                            },
                        ],
                    },
                ],
            },
        ],
        personas: [],
        translator: "ko",
        translatorType: "llm",
        translatorPresets: [createTranslatorPreset("Default", { id: "default" })],
        translatorPresetId: "default",
        llmTranslationTarget: "message",
        theme: "standard",
        zoomsize: 100,
        lineHeight: 1.25,
        iconsize: 100,
        enableBlockPartialEdit: false,
        enableDragPartialEdit: false,
        useChatCopy: true,
    });
    selectChat(ref.chaId, ref.chatId);
    selectCharacter(ref.chaId);
    alertStore.clearStatus();
    target = document.createElement("div");
    document.body.append(target);
});
afterEach(async () => {
    if (rowMounted) await unmount(instance);
    rowMounted = false;
    chatStore.endServerJob("row");
    chatStore.endServerJob("history-reader");
    target.remove();
    alertStore.clearStatus();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

let streamId = 0;
function streamRow(mode: StreamingDisplayOptimizationMode, text = message) {
    settings.ui.streamingDisplayOptimizationMode = mode;
    const generationId = `row-${++streamId}`;
    expect(
        chatStore.applyServerGeneration(ref, { jobId: "row", generationId, messageId: "message", text, seq: 1 }),
    ).toBe(true);
}

async function render(
    mode: StreamingDisplayOptimizationMode = "off",
    props: Partial<ComponentProps<typeof Chat>> = {},
) {
    instance = mount(Chat, {
        target,
        props: {
            chatRef: ref,
            messageId: "message",
            message,
            idx: 0,
            role: "char",
            name: "Owner",
            img: "",
            character: createSimpleCharacter(characterList()[0]),
            isLastMemory: false,
            streamingOptimizationMode: mode,
            ...props,
        },
    });
    rowMounted = true;
    flushSync();
    await instance.whenRendered();
    flushSync();
}

it("re-renders the message body on a GUI reload", async () => {
    await render();
    const body = target.querySelector(".chattext p")!;
    expect(body).not.toBeNull();
    expect(body.textContent).toBe(message);
    ReloadGUIPointer.update((value) => value + 1);
    await finishDisplay();
    expect(body.isConnected).toBe(false);
    expect(target.querySelector(".chattext p")?.textContent).toBe(message);
});

it("leaves the departing row intact when switching chats and bumping the GUI twice", async () => {
    const next = chatStore.createChat(ref.chaId, { ...findChat(ref)!, id: "other", message: [] });
    ReloadChatPointer.set({ "m:message": 1 });
    await render();
    const body = target.querySelector(".chattext p")!;
    expect(body).not.toBeNull();
    selectChat(ref.chaId, next.id!);
    ReloadGUIPointer.update((value) => value + 1);
    ReloadGUIPointer.update((value) => value + 1);
    await finishDisplay();
    expect(body.isConnected).toBe(true);
    expect(body.textContent).toBe(message);
});

it("switches a mounted row between comment and normal presentation through updateRow", async () => {
    await render("off", { isComment: false });
    const row = target.querySelector(".risu-chat");
    const expectNormalPresentation = () => {
        expect(target.querySelector(".chattext")?.textContent).toContain(message);
        expect(target.querySelector(".justify-center.italic")).toBeNull();
        for (const control of [".button-icon-edit", ".button-icon-copy", ".button-icon-remove"]) {
            expect(target.querySelector(control)).not.toBeNull();
        }
    };
    expectNormalPresentation();

    instance.updateRow({ isComment: true });
    flushSync();
    expect(target.querySelector(".justify-center.italic")?.textContent?.trim()).toBe(message);
    expect(target.querySelector(".chattext")).toBeNull();
    const remove = target.querySelector(".button-icon-remove");
    expect(remove).not.toBeNull();
    expect([...target.querySelectorAll("button")]).toEqual([remove]);
    expect(target.querySelector(".risu-chat")).toBe(row);

    instance.updateRow({ isComment: false });
    flushSync();
    await instance.whenRendered();
    flushSync();
    expectNormalPresentation();
    expect(target.querySelector(".risu-chat")).toBe(row);
});

it.each(["off", "balanced", "strong"] as const)(
    "hides translate and retranslate while the message streams in %s mode and restores them afterwards",
    async (mode) => {
        setChatMeta(ref, { autoTranslate: true });
        await render(mode);
        const translate = () => target.querySelector(".button-icon-translate");
        const retranslate = () =>
            [...target.querySelectorAll("button")].find((button) => button.textContent?.includes(language.retranslate));
        expect(translate()).not.toBeNull();
        expect(retranslate()).toBeDefined();

        streamRow(mode);
        instance.updateRow({ isOptimizedStreamingMessage: mode !== "off" });
        flushSync();
        expect(translate()).toBeNull();
        expect(retranslate()).toBeUndefined();

        chatStore.endServerJob("row");
        instance.updateRow({ isOptimizedStreamingMessage: false });
        flushSync();
        await instance.whenRendered();
        expect(translate()).not.toBeNull();
        expect(retranslate()).toBeDefined();
    },
);

it.each(["own wait", "newer wait", "newer progress", "denied fallback"] as const)(
    "rich-copy fallback clears only the copy's status and reports denied fallback (%s)",
    async (statusCase) => {
        await render();
        vi.mocked(alertError).mockClear();
        let rejectWrite!: (error: unknown) => void;
        const richWrite = vi.spyOn(navigator.clipboard, "write").mockImplementation(
            () =>
                new Promise<void>((_resolve, reject) => {
                    rejectWrite = reject;
                }),
        );
        const plainWrite =
            statusCase === "denied fallback"
                ? vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"))
                : vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
        target.querySelector<HTMLButtonElement>(".button-icon-copy")!.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(richWrite).toHaveBeenCalledOnce();
        const owned = alertStore.status();
        expect(owned?.type).toBe("wait");
        const newer =
            statusCase === "own wait" || statusCase === "denied fallback"
                ? null
                : ({
                      type: statusCase === "newer wait" ? "wait" : "progress",
                      msg: owned!.msg,
                  } as const);
        if (newer) alertStore.set(newer);
        rejectWrite(new Error("Clipboard rich content denied"));
        await vi.advanceTimersByTimeAsync(0);
        expect(plainWrite).toHaveBeenCalledOnce();
        expect(plainWrite).toHaveBeenCalledWith(message);
        expect(alertError).toHaveBeenCalledTimes(statusCase === "denied fallback" ? 1 : 0);
        expect(alertStore.status()).toBe(newer);
    },
);

it("rich copy keeps the sender name literal while preserving template formatting", async () => {
    const name = "A <b>B</b> & C";
    await render("off", { name });
    const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
    target.querySelector<HTMLButtonElement>(".button-icon-copy")!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenCalledOnce();
    const html = await (await write.mock.calls[0][0][0].getType("text/html")).text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    const heading = doc.querySelector("h3")!;
    expect(heading.textContent).toBe(name);
    expect(heading.children).toHaveLength(0);
    expect(heading.style.fontWeight).toBe("600");
    expect(doc.querySelector("p")?.textContent).toBe(message);
});

it("custom GUI keeps character defaults, stored chat variables, nested CBS and message text literal", async () => {
    const value = "First <strong>note</strong> & more";
    const stored = 'Two "quotes" & <em>details</em>';
    const last = "Final <span>line</span>";
    updateCharacter(ref.chaId, { defaultVariables: `entry=${value}`, desc: "About {{getvar::entry}}" });
    chatStore.mergeChatMeta(ref, "scriptstate", { $stored: stored, $rows: JSON.stringify([stored]) });
    chatStore.patchMessage(ref, "message", { data: last });
    settings.ui.theme = "customHTML";
    const cbs = "{{getvar::entry}}|{{getvar::stored}}|{{description}}|{{lastmessage}}";
    const expected = `${value}|${stored}|About ${value}|${last}`;
    settings.ui.guiHTML =
        '<div class="owner-template"><style>/* owner */</style>{{#if 1}}<strong>A &amp; B</strong>' +
        `<span class="values">${cbs}</span>{{/}}` +
        "{{#each {{getvar::rows}} as item}}<p>{{slot::item}}</p>{{/}}</div>";
    expect(parser.risuChatParser(cbs)).toBe(expected);
    await render();
    const box = target.querySelector(".owner-template")!;
    expect(box.querySelector("strong")?.textContent).toBe("A & B");
    expect(box.querySelector("style")?.textContent?.trim()).toBe("/* owner */");
    const values = box.querySelector(".values")!;
    expect(values.textContent).toBe(expected);
    expect(values.children).toHaveLength(0);
    expect(box.querySelector("p")?.textContent).toBe(stored);
    expect(box.querySelector("p")?.children).toHaveLength(0);
    expect(parser.risuChatParser(cbs, { chatRef: ref })).toBe(expected);
});

it("custom GUI applies conditions and loops before the browser builds table rows", async () => {
    settings.ui.theme = "customHTML";
    settings.ui.guiHTML =
        '<table class="owner-table">{{#if 0}}<tr><td>Hidden</td></tr>{{/}}' +
        "{{#each [1,2] as n}}<tr><td>{{slot::n}}</td></tr>{{/}}</table>";
    await render();
    expect(Array.from(target.querySelectorAll(".owner-table td"), (cell) => cell.textContent)).toEqual(["1", "2"]);
});

it("custom GUI quotes attribute values and keeps style text owned by the template", async () => {
    const value = 'New "label" & more';
    chatStore.mergeChatMeta(ref, "scriptstate", { $label: value, $css: "/* from a variable */" });
    settings.ui.theme = "customHTML";
    settings.ui.guiHTML =
        '<div class="owner-template"><style>{{getvar::css}}</style><span class="title {{getvar::label}}">Tag</span></div>';
    await render();
    const box = target.querySelector(".owner-template")!;
    expect(box.querySelector("span")?.className).toBe(`title ${value}`);
    expect(box.textContent).not.toContain("from a variable");
});

it.each([
    ["a variable", `<i class=" style=color:{{getvar::color}} ">x</i>`],
    ["a name in two parts", `<i class=" sty{{#if 1}}le=color:red{{/if}} ">x</i>`],
])("custom GUI makes no style of %s behind a tag that a macro cuts", async (_, behind) => {
    chatStore.mergeChatMeta(ref, "scriptstate", { $color: "red" });
    settings.ui.theme = "customHTML";
    const own = '<div class="owner-template" style="color:blue"><style>/* <table> */</style>';
    settings.ui.guiHTML = `${own}<p class="{{#if 0}}">{{/if}}${behind}</p></div>`;
    await render();
    const box = target.querySelector(".owner-template")!;
    expect(box.querySelector("style")?.textContent?.trim()).toBe("/* <table> */");
    const styled = [box, ...box.querySelectorAll("[style]")];
    expect(styled.map((element) => element.getAttribute("style")).filter(Boolean)).toEqual(["color: blue;"]);
});

/** The styles that a custom GUI row draws, its sheets first, in a chat with these variables. */
async function guiStyles(template: string, variables: Record<string, string>) {
    const stored = Object.entries(variables).map(([name, value]) => [`$${name}`, value]);
    chatStore.mergeChatMeta(ref, "scriptstate", Object.fromEntries(stored));
    settings.ui.theme = "customHTML";
    settings.ui.guiHTML = `<div class="owner-template">${template}</div>`;
    await render();
    const box = target.querySelector(".owner-template")!;
    const sheets = Array.from(box.querySelectorAll("style"), (sheet) => sheet.textContent!.trim());
    const own = Array.from(box.querySelectorAll("[style]"), (element) => element.getAttribute("style")!);
    return [...sheets, ...own.filter(Boolean)];
}

it.each([
    [
        "conditions in a style",
        `<p style="{{#if {{equal::{{role}}::char}}}}text-align:right{{/if}}{{#if 0}}color:red{{/if}}">x</p>`,
        "text-align: right;",
    ],
    ["a number in a style", `<p style="width:{{getvar::hp}}%">x</p>`, "width: 40%;"],
    [
        "values in a sheet",
        "<style>.a{color:{{getvar::color}};width:{{? {{getvar::hp}} / 2}}px}.b{color:#{{getvar::hex}}}</style>",
        ".a{color:rgba(1, 2, 3, .5);width:20px}.b{color:#00ff7f}",
    ],
    // An empty block is what CSS makes of these tags: it skips them in a sheet, and in a `style=` also what is behind.
    [
        "tags that CBS leaves as text in a sheet",
        `<style>{{// {{user}}'s }}\n.a{color:red}\n{{setvar::a::"}}@media print{.b{}}</style>`,
        "{{}}\n.a{color:red}\n{{}}@media print{.b{}}",
    ],
    ...["{{:else}}", "{{else}}", "{{#else}}", "{{:else if {{getvar::hp}}}}", "{{// or }}"].map((tag) => [
        `${tag} in an \`{{#if}}\``,
        `<p style="{{#if 1}}text-align:right;${tag}text-align:left;{{/if}}">x</p>`,
        "text-align: right;",
    ]),
    [
        "such tags in a text",
        `<style>.a{quotes:"{{#if 1}}a{{:else}}b{{/if}}" "{{// {{getvar::hp}} }}"}</style>`,
        String.raw`.a{quotes:"a\7b \7b \3a else\7d \7d b" "\7b \7b \2f \2f  40 \7d \7d "}`,
    ],
    [
        "a list with a text in quotes",
        "<style>.a{font-family:{{getvar::font}}}</style>",
        ".a{font-family:'Noto Sans KR', sans-serif}",
    ],
    [
        "a loop and names in a sheet",
        "<style>{{#each [1,2] as n}}.a-{{slot::n}}:nth-child({{slot::n}}){top:{{slot::n}}px}{{/each}}</style>",
        ".a-1:nth-child(1){top:1px}.a-2:nth-child(2){top:2px}",
    ],
    [
        "a choice between rules",
        "<style>{{#when 0}}.b{}{{:else}}@media (min-width:{{getvar::hp}}px){#c{color:red}}{{/when}}</style>",
        "@media (min-width:40px){#c{color:red}}",
    ],
    [
        "a choice in lines of their own",
        "<style>{{#when 0}}\n.b{}\n{{:else}}\n  .c{color:red}\n{{/when}}</style>",
        ".c{color:red}",
    ],
    [
        "a choice between values that no macro can give, as the help says",
        `<p style="width:{{#when {{equal::{{getvar::hp}}::40}}}}calc(100% - 4px){{:else}}var(--w){{/when}};aspect-ratio:{{#when 0}}1/1{{:else}}16/9{{/when}}">x</p>`,
        "width: calc(100% - 4px); aspect-ratio: 16 / 9;",
    ],
    ["a condition in a selector", "<style>.a{{#if 1}} .b {{/if}}{color:red}</style>", ".a.b{color:red}"],
    [
        "a picture that a condition chooses",
        "<style>.a{background:{{#if 1}}url(https://a.example.com/a.png){{/if}};top:{{getvar::hp}}px}</style>",
        ".a{background:url(https://a.example.com/a.png);top:40px}",
    ],
    [
        "text in quotes",
        `<style>.a::before{content:"{{getvar::name}}"}</style>`,
        String.raw`.a::before{content:"Ann \22 A\22  Lee"}`,
    ],
    [
        "a number in a text with a slash",
        `<style>.a::before{content:"{{getvar::hp}}/100"}</style>`,
        `.a::before{content:"" "40" "/100"}`,
    ],
    ["a text in a selector", `<style>[title="{{getvar::hp}}/100"]{}</style>`, `[title="40/100"]{}`],
    [
        "text behind a backslash",
        String.raw`<style>.a::before{content:"C:\\{{getvar::hp}}"}</style>`,
        String.raw`.a::before{content:"C:\\" "40" ""}`,
    ],
    [
        "an icon and a name behind a quotation mark",
        String.raw`<style>.a::before{content:"\{{getvar::icon}}"}.b::before{content:"\201C{{getvar::hp}}"}</style>`,
        String.raw`.a::before{content:"\f101"}.b::before{content:"\201C 40"}`,
    ],
    [
        "a text with a colon where only one text may stand",
        `<style>.a{Quotes:"{{getvar::hp}}: " "/";list-style:inside "{{getvar::hp}}: "}</style>`,
        `.a{Quotes:"40: " "/";list-style:inside "40: "}`,
    ],
])("custom GUI evaluates %s", async (_, template, style) => {
    const values = { hp: "40", color: "rgba(1, 2, 3, .5)", hex: "00ff7f", name: 'Ann "A" Lee', icon: "f101" };
    expect(await guiStyles(template, { ...values, font: "'Noto Sans KR', sans-serif" })).toEqual([style]);
});

it.each([
    ["a second rule", ".a{color:{{getvar::value}}}", "red}body{opacity:.2", ".a{color: }"],
    [
        "a second sheet",
        ".a{color:{{getvar::value}}}",
        '</style><style>@import "https://a.example.com/a.css";',
        ".a{color: }",
    ],
    ["a second declaration", ".a{color:{{getvar::value}}}", "red;position:fixed", ".a{color: }"],
    ["a text without its end", ".a{color:{{getvar::value}}}", `'a' "b`, ".a{color: }"],
    ["a second selector", ".a{{getvar::value}}{color:red}", ", body", ".a_{color:red}"],
    ["a tag that CBS leaves as text", ".a{{getvar::value}} .b{color:red}", "{{x}}", ".a_ .b{color:red}"],
    ["another condition", "@media {{getvar::value}}{.a{}}", "print,all", "@media _{.a{}}"],
    ["the end of a comment", "/*{{getvar::value}}*/.a{color:red}", "*/body{opacity:.2}/*", "/* */.a{color:red}"],
    ["the start of a comment", ".a{width:calc(6px/{{getvar::value}}*2)}.b{}", "", ".a{width:calc(6px/ *2)}.b{}"],
    [
        "the end of a text",
        `.a{content:"{{getvar::value}}"}`,
        '"}body{opacity:0}',
        String.raw`.a{content:"" "\22 \7d body\7b opacity\3a 0\7d " ""}`,
    ],
    [
        "the lines behind a text without its end",
        String.raw`.a{content:"\{{getvar::value}}` + "\n;color:red}",
        "f101",
        String.raw`.a{content:"\_` + "\n;color:red}",
    ],
    ["the end of an old comment", "{{getvar::value}}>.b{color:red}", "--", "_>.b{color:red}"],
    ["the end of an old comment before an at-rule", `{{getvar::value}}>@import "/a.css";`, "--", `_>@import "/a.css";`],
    ["the end of an old comment around nothing", "-{{getvar::value}}->.b{color:red}", "", "- ->.b{color:red}"],
    ["the start of an old comment", "<!{{getvar::value}}.b{color:red}", "--a", "<!_.b{color:red}"],
    ["the start of an old comment around nothing", "<{{getvar::value}}!--.b{color:red}", "", "< !--.b{color:red}"],
    ["an escape", String.raw`.a\7{{getvar::value}} b{color:red}`, "5", String.raw`.a\7_ b{color:red}`],
    [
        "a sign that an address needs",
        String.raw`.a{--b:"\{{getvar::value}}\{{getvar::value}}a.example.com"}`,
        "2f",
        String.raw`.a{--b:"\ \ a.example.com"}`,
    ],
    ["an address", ".a{background:{{getvar::value}}}", "url(https://a.example.com/a.png)", ".a{background: }"],
    [
        "a part of an address",
        ".a{background:url(/{{getvar::value}}.png)}",
        "a",
        `.a{background:url("data:image/svg+xml;held=,")}`,
    ],
    [
        "an address through a variable of CSS",
        `.a{--b:"{{getvar::value}}";background:image-set(var(--b) 1x)}`,
        "//a.example.com",
        String.raw`.a{--b:"" "\2f \2f a\2e example\2e com" "";background:url("data:image/svg+xml;held=,")}`,
    ],
    ["the name of a function", `.a{background:{{getvar::value}}("/a.png")}`, "url", `.a{background:_("/a.png")}`],
    ["the name of a function behind a color", ".a{color:#{{getvar::value}}rl(/a)}", "a,u", ".a{color:#_rl(/a)}"],
    ["a function of the template", ".a{color:{{getvar::value}}}", "--lab(1)", ".a{color: }"],
    [
        "the end of a function's name",
        `.a{color:--\\66 {{getvar::value}};width:--\u00a0{{getvar::value}}}`,
        "lab(1)",
        `.a{color:--\\66   lab(1);width:--\u00a0  lab(1)}`,
    ],
    [
        "an address through a variable behind the name of another property",
        `.a{quotes:x;--b:"{{getvar::value}}";--c:quotes,"{{getvar::value}}";--d:var(--e,(;quotes:x))"{{getvar::value}}"}`,
        "/b",
        String.raw`.a{quotes:x;--b:"" "\2f b" "";--c:quotes,"" "\2f b" "";--d:var(--e,(;quotes:x))"" "\2f b" ""}`,
    ],
    ["the name of an at-rule", `@{{getvar::value}} "/a.css";`, "import", `@_ "/a.css";`],
    [
        "the end of the first half of a choice",
        "{{#when 1}}.a{top:{{getvar::value}}1px}.b{color:red}{{:else}}.c{}{{/when}}",
        "{{:else}}",
        ".a{top: 1px}.b{color:red}",
    ],
    [
        // CBS writes a `<` where a block without an end began.
        "the end of the sheet by a block without an end",
        "{{#if {{getvar::value}}}}/style><b>{{#else}}{{/if}}",
        "0",
        "/style><b>{{}}",
    ],
    [
        "both halves of a choice",
        `{{#when 1}}.a{--b:"{{getvar::value}}"}{{:else}}body{opacity:.2}{{/when}}`,
        "a\nb",
        String.raw`.a{--b:"a\a b"}`,
    ],
])("custom GUI lets no macro in a style give %s", async (_, css, value, style) => {
    expect(await guiStyles(`<style>${css}</style>`, { value })).toEqual([style]);
});

it.each([
    [
        "an else in a condition in the first half of a choice",
        "<style>{{#when 1}}.a{top:{{#if 1}}{{getvar::hp}}px{{:else}}0{{/if}}}{{:else}}.b{}{{/when}}.c{top:0}</style>",
        ".a{top:40px.c{top:0}",
    ],
    [
        "an else in a condition in the second half of a choice",
        "<style>{{#when 0}}.a{top:{{#if 1}}{{getvar::hp}}px{{:else}}0{{/if}}}{{:else}}.b{}{{/when}}.c{top:0}</style>",
        "0}{{}}.b{}.c{top:0}",
    ],
    [
        "an else that does not stand in a line of its own",
        "<style>{{#when 1}}.a{\ntop:0\n}{{:else}}.b{top:{{getvar::hp}}px}{{/when}}</style>",
        ".a{\ntop:0\n}{{}}.b{top:40px}",
    ],
    [
        "a condition from one sheet to the next",
        "<style>.a{top:0}{{#if 0}}.b{}</style><style>.c{}{{/if}}.d{top:{{getvar::hp}}px}</style>",
        ".a{top:0}.d{top:40px}",
    ],
])("custom GUI cuts a style as RisuAI does by %s", async (_, template, style) => {
    expect(await guiStyles(template, { hp: "40" })).toEqual([style]);
});

it("custom GUI leaves out a style with CSS from a function", async () => {
    const template = "<style>{{#func f}}red{{/func}}.a{color:{{call::f}}}</style>";
    expect((await guiStyles(`${template}<p style="top:1px">x</p>`, {})).filter(Boolean)).toEqual(["top: 1px;"]);
});

it("custom GUI takes the entries of a list and the arguments of a function as text", async () => {
    // The first one reads the random part of the template's references, and writes its rule anew for the whole page.
    const nonce = "{{settempvar::n::{{replace::{{arrayelement::{{split::$`:::}}::0}}::\ue000::}}}}";
    const piece = (mark: string, n: number) => `${mark}{{tempvar::n}}:${n}\ue001`;
    const macro = piece("\ue003", 4);
    const sheet = `${piece("\ue000", 2)}${macro}body${macro}${piece("\ue002", 5)}${piece("\ue000", 6)}`;
    const texts = [nonce + sheet, "a$'\n$`b", "0}}{{#if 1", "{{/if}}{{user}}", "{{slot::y}}", "a{", "{#if 1", "}"];
    const drawn = `{{slot::x}}{{#if {{equal::{{slot::x}}::a{}}}}!{{/if}}`;
    const list = `<ul>{{#each {{getvar::texts}} as x}}<li style='--x:"{{slot::x}}"'>${drawn}</li>{{/each}}</ul>`;
    const calls = texts.map((_, i) => `{{call::f::{{getvar::t${i}}}}}`).join("");
    const variables = Object.fromEntries(texts.map((text, i) => [`t${i}`, text]));
    const styles = await guiStyles(
        `<style>.a-{{getvar::m}}{opacity:.2}</style>${list}{{#func f}}<p>{{arg::1}}</p>{{/func}}${calls}`,
        { ...variables, texts: JSON.stringify(texts), m: "b" },
    );
    expect(styles).toHaveLength(1 + texts.length);
    expect(styles[0]).toBe(".a-b{opacity:.2}");
    const shown = (name: string) =>
        Array.from(target.querySelectorAll(`.owner-template ${name}`), (e) => e.textContent);
    expect(shown("li")).toEqual(texts.map((text) => text + (text === "a{" ? "!" : "")));
    // CBS ends an argument at the first two colons.
    expect(shown("p")).toEqual(texts.map((text) => text.split("::")[0]));
});

it.each([
    [
        "a text that a line break cuts",
        '.b{background:image-set("//a.example.com/x\n)}',
        '.b{background:image-set("\n\n)}',
    ],
    ["another address with a blank", '.b{background:url("\u00a0//a.example.com/x")}', undefined],
])(
    "custom GUI loads no address in two parts that a plugin's save took for nothing in %s",
    async (_, css, own = css) => {
        const template = `<style>${css}.a{background:url(//a.exam{{#if 1}}ple.com/x{{/if}})}</style>`;
        expect([...styleServers("guiHTML", template)]).toEqual([]);
        expect(await guiStyles(template, {})).toEqual([`${own}.a{background:url("data:image/svg+xml;held=,")}`]);
    },
);

it("custom GUI imports no style sheet that a plugin's save took for a picture", async () => {
    const template = `<style>@im{{#if 1}}port{{/if}} url("data:text/css,*{background:url(//a.example.com)}");</style>`;
    expect([...styleServers("guiHTML", template)]).toEqual([]);
    expect(await guiStyles(template, {})).toEqual(['@import url("data:image/svg+xml;held=,");']);
});

it("custom GUI draws a style whose tag a condition keeps, and not as text without the tag", async () => {
    const sheet = (shown: number) => `{{#if ${shown}}}<style>{{/if}}.a{top:${shown}}</style>`;
    expect(await guiStyles(`x${sheet(1)}${sheet(0)}`, {})).toEqual([".a{top:1}"]);
    expect(target.querySelector(".owner-template")!.textContent!.replace(/\s/g, "")).toBe("x.a{top:1}");
});

it("custom GUI stops when a loop makes a style longer than one evaluation may be", async () => {
    settings.ui.theme = "customHTML";
    const sheet = `<style>${".a{color:red}".repeat(8000)}.b{top:{{slot::n}}px}</style>`;
    settings.ui.guiHTML = `<div class="owner-template">{{#each {{range::[1,100]}} as n}}${sheet}{{/each}}</div>`;
    await render();
    expect(target.querySelector(".owner-template")).toBeNull();
});

it.each(["name", "nickname"] as const)(
    "custom GUI keeps the character %s, bot alias, and persona as text while prompt CBS keeps raw names",
    async (source) => {
        const name = "A <b>B</b> & C";
        const persona = "P <i>Q</i> & R";
        updateCharacter(ref.chaId, {
            name: source === "name" ? name : "Owner",
            nickname: source === "nickname" ? name : "",
        });
        settings.personas = [{ id: "gui-persona", name: persona, personaPrompt: "", icon: "" }];
        setChatMeta(ref, { personaId: "gui-persona" });
        settings.ui.theme = "customHTML";
        settings.ui.guiHTML =
            '<div class="owner-template"><strong>Sender</strong><span class="names">{{char}}|{{bot}}|{{user}}</span></div>';
        const cbs = "{{char}}|{{bot}}|{{user}}";
        const expected = `${name}|${name}|${persona}`;
        expect(parser.risuChatParser(cbs, { chatRef: ref })).toBe(expected);

        await render();
        const names = target.querySelector(".owner-template .names")!;
        expect(names.textContent).toBe(expected);
        expect(names.children).toHaveLength(0);
        expect(target.querySelector(".owner-template > strong")?.textContent).toBe("Sender");
        expect(parser.risuChatParser(cbs, { chatRef: ref })).toBe(expected);
    },
);

it.each(["mounted", "unmounted", "already selected"] as const)(
    "rich copy keeps its row's avatar when another character is selected (%s)",
    async (rowState) => {
        const avatar = "data:image/png;base64,AQ==";
        updateCharacter(ref.chaId, { image: avatar });
        addCharacter({ chaId: "other", name: "Other", image: "data:image/png;base64,Ag==" });
        vi.spyOn(globalApi, "getFileSrc").mockImplementation(async (path) => path);
        if (rowState === "already selected") selectCharacter("other");
        await render();
        let finish!: (html: string) => void;
        const parsing = new Promise<string>((resolve) => (finish = resolve));
        const parse = vi.spyOn(parser, "ParseMarkdown").mockReturnValueOnce(parsing);
        const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
        target.querySelector<HTMLButtonElement>(".button-icon-copy")!.click();
        expect(parse).toHaveBeenCalledOnce();
        if (rowState === "unmounted") {
            await unmount(instance);
            rowMounted = false;
        }
        selectCharacter("other");
        flushSync();
        finish(`<p>${message}</p>`);
        await vi.advanceTimersByTimeAsync(0);

        expect(write).toHaveBeenCalledOnce();
        const html = await (await write.mock.calls[0][0][0].getType("text/html")).text();
        const doc = new DOMParser().parseFromString(html, "text/html");
        expect(doc.querySelector("img")?.getAttribute("src")).toBe(avatar);
        expect(doc.querySelector("p")?.textContent).toBe(message);
    },
);

it("shows a read candidate's counter between active arrows with swipe off and hides the counter for a single reply", async () => {
    settings.ui.swipe = false;
    const current = JSON.parse(JSON.stringify(findChat(ref)!));
    current.message[0] = {
        ...current.message[0],
        candidates: [
            { id: "first", data: "First" },
            { id: "second", data: message },
            { id: "third", data: "Third" },
        ],
        selected: 1,
        candidatesRevision: 7,
    };
    acceptRemoteChat({ characterId: ref.chaId, id: ref.chatId, revision: "remote:1:7", data: current });
    const read = findChat(ref)!.message[0];
    const previous = vi.fn();
    const next = vi.fn();
    await render("off", {
        candidateCount: read.candidates!.length,
        candidateIndex: read.selected!,
        candidateCarrier: true,
        unReroll: previous,
        onReroll: next,
    });
    const left = target.querySelector<HTMLButtonElement>(".button-icon-unreroll")!;
    const right = target.querySelector<HTMLButtonElement>(".button-icon-reroll")!;
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    expect(left.disabled).toBe(false);
    expect(right.disabled).toBe(false);
    const counter = left.nextElementSibling!;
    expect(counter.textContent).toBe("2/3");
    expect(counter.nextElementSibling).toBe(right);
    left.click();
    right.click();
    expect(previous).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledOnce();
    instance.updateRow({ candidateCount: 1, candidateIndex: 0 });
    flushSync();
    expect(counter.isConnected).toBe(false);
    expect(target.textContent).not.toContain("1/1");
});

async function windowedRow(source: string, bilingual = false) {
    const full = JSON.parse(JSON.stringify(findChat(ref)!));
    full.note = "{{upper::{{previous_chat_log::0}}}}";
    full.autoTranslate = bilingual;
    full.bilingualDisplay = bilingual;
    full.message = [
        { chatId: "older-user", role: "user", data: "Older user." },
        { chatId: "older-char", role: "char", data: "Older answer." },
        { chatId: "held-user", role: "user", data: "Held user." },
        {
            ...full.message[0],
            data: source,
            translation: bilingual
                ? {
                      text: "번역",
                      sourceHash: translationSourceHash(source),
                      targetLanguage: "ko",
                      translatedAt: 1,
                  }
                : undefined,
        },
    ];
    chatStore.forgetCharacter(ref.chaId, { discard: true });
    chatStore.assembleChats(
        characterList(),
        [{ characterId: ref.chaId, id: ref.chatId, revision: "r1", trashedAt: null, data: full }],
        [{ characterId: ref.chaId, revision: "o1", ids: [ref.chatId] }],
    );
    selectChat(ref.chaId, ref.chatId);
    const fixture = chatWindowFixture(ref);
    await fixture.page(2, 2);
    return fixture;
}

async function finishDisplay() {
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    await instance.whenRendered();
    flushSync();
}

it("keeps plain row and custom GUI nodes intact when newer history joins the window", async () => {
    const fixture = await windowedRow("Hello");
    await fixture.page(1, 1);
    settings.ui.theme = "customHTML";
    settings.ui.guiHTML = '<div class="kept">Template</div>';
    await render("off", { messageId: "older-char", message: "Older answer." });
    const gui = target.querySelector(".kept")!;
    expect(gui).not.toBeNull();
    await fixture.page(2, 1, true);
    await finishDisplay();
    expect(gui.isConnected).toBe(true);
    expect(gui.textContent).toBe("Template");
});

it.each(["Hello", "{{role}}|{{chatindex}}"])(
    "keeps the rendered body stable on a local offset shift for %s",
    async (source) => {
        const fixture = await windowedRow(source);
        await render("off", { message: source, idx: 1, absoluteChatIndex: 3 });
        const body = target.querySelector(".chattext p")!;
        expect(body).not.toBeNull();
        for (const start of [1, 0]) {
            await fixture.page(start, 1, true);
            instance.updateRow({ idx: 3 - start });
            await finishDisplay();
            expect(body.isConnected).toBe(true);
        }
        expect(target.querySelector(".chattext")?.textContent?.trim()).toBe(source === "Hello" ? source : "char|3");
    },
);

it("refreshes scalar CBS only when its absolute position changes", async () => {
    await render("off", { message: "{{char}}|{{chatindex}}|{{role}}" });
    const body = () => target.querySelector(".chattext")?.textContent?.trim();
    expect(body()).toBe("Owner|0|char");
    const paragraph = target.querySelector(".chattext p")!;
    chatStore.appendMessage(ref, { role: "char", chatId: "later", data: "New" });
    await finishDisplay();
    expect(paragraph.isConnected).toBe(true);
    expect(body()).toBe("Owner|0|char");
    chatStore.appendMessage(ref, { role: "user", chatId: "earlier", data: "Earlier" }, { anchor: { start: true } });
    instance.updateRow({ idx: 1, absoluteChatIndex: 1 });
    await finishDisplay();
    expect(body()).toBe("Owner|1|char");
});

it("leaves plain and scalar display text windowed while giving the row its absolute index", async () => {
    const fixture = await windowedRow("Hello");
    await render("off", { message: "Hello", idx: 1 });
    expect(target.querySelector(".chattext")?.textContent?.trim()).toBe("Hello");
    instance.updateRow({ message: "{{char}}|{{chatindex}}|{{lastmessageid}}" });
    await finishDisplay();
    expect(target.querySelector(".chattext")?.textContent?.trim()).toBe("Owner|3|3");
    chatStore.appendMessage(ref, { role: "char", chatId: "newer", data: "Next" });
    await finishDisplay();
    expect(target.querySelector(".chattext")?.textContent?.trim()).toBe("Owner|3|4");
    expect(fixture.fullReads()).toBe(0);
    expect(chatStore.chatWindow(ref)?.hasOlder).toBe(true);
});

it("hydrates display history and indirect fields before parsing and resolves the row position after prepend", async () => {
    const source = "{{previouschatlog::0}}|{{previous_chat_log::0}}|{{persona}}|{{authornote}}|{{chatindex}}";
    const fixture = await windowedRow(source);
    settings.personas = [{ id: "reader", name: "User", personaPrompt: "{{previouschatlog::0}}", icon: "" }];
    const release = deferred<void>();
    fixture.holdFullRead(() => release.promise);
    let settled = false;
    const pendingRender = render("off", { message: source, idx: 1 }).then(() => {
        settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(fixture.fullReads()).toBe(1);
    expect(settled).toBe(false);
    expect(target.querySelector(".chattext")?.textContent ?? "").not.toContain("Held user.");
    release.resolve();
    await pendingRender;
    expect(settled).toBe(true);
    expect(target.querySelector(".chattext")?.textContent?.trim()).toBe(
        "Older user.|Older user.|Older user.|OLDER USER.|3",
    );
    expect(chatStore.chatWindow(ref)).toBeUndefined();
});

it("resolves whenRendered when an in-flight display pre-pass is interrupted by unmount", async () => {
    const source = "{{previouschatlog::0}}";
    const fixture = await windowedRow(source);
    const release = deferred<void>();
    fixture.holdFullRead(() => release.promise);
    let settled = false;
    const pendingRender = render("off", { message: source, idx: 1 }).then(() => {
        settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await unmount(instance);
    rowMounted = false;
    await pendingRender;
    expect(settled).toBe(true);
    release.resolve();
});

it("hydrates the stored bilingual source even when the displayed translation is plain", async () => {
    const source = "{{previous_chat_log::0}}";
    const fixture = await windowedRow(source, true);
    await render("off", { message: source, idx: 1 });
    await finishDisplay();
    const text = target.querySelector(".chattext")?.textContent;
    expect(text).toContain("번역");
    expect(text).toContain("Older user.");
    expect(text).not.toContain("Held user.");
    expect(fixture.fullReads()).toBe(1);
});

it("hydrates raw-stream copy before writing its CBS-expanded clipboard text", async () => {
    const source = "{{previous_chat_log::0}}";
    const fixture = await windowedRow(source);
    await render("strong", { message: source, rawStreamingText: source, idx: 1, isOptimizedStreamingMessage: true });
    expect(fixture.fullReads()).toBe(0);
    const written = deferred<ClipboardItem[]>();
    const write = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
        written.resolve(items);
    });
    target.querySelector<HTMLButtonElement>(".button-icon-copy")!.click();
    expect(write).toHaveBeenCalledOnce();
    const items = await written.promise;
    expect(await (await items[0].getType("text/plain")).text()).toBe("Older user.");
    expect(fixture.fullReads()).toBe(1);
});

it.each(["stream", "unacknowledged edit"] as const)(
    "shows held history after a refused load with %s and retries once work settles, not per chunk",
    async (work) => {
        const source = "{{previouschatlog::0}}";
        const fixture = await windowedRow(source);
        if (work === "stream")
            chatStore.applyServerGeneration(ref, {
                jobId: "history-reader",
                messageId: "message",
                generationId: "history-refusal",
                text: source,
                seq: 1,
            });
        else chatStore.setMessageText(ref, "held-user", "Held user.");
        const attempts = vi.spyOn(chatStore, "ensureFullChatLoaded");
        await render("off", { message: source, idx: 1 });
        await finishDisplay();
        expect(target.querySelector(".chattext")?.textContent?.trim()).toBe("Held user.");
        expect(attempts).toHaveBeenCalledTimes(1);
        for (const chunk of ["one", "two"]) {
            instance.updateRow({ message: `${source} ${chunk}` });
            await finishDisplay();
            expect(target.querySelector(".chattext")?.textContent?.trim()).toBe(`Held user. ${chunk}`);
        }
        expect(attempts).toHaveBeenCalledTimes(1);
        if (work === "stream") chatStore.endServerJob("history-reader");
        else {
            const pending = chatStore.takeChatWork(new Set());
            chatStore.ackChatWork(
                pending,
                pending.groups.map((group) => ({
                    characterId: group.characterId,
                    id: group.chatId,
                    revision: "00000000-0000-0000-0000-000000000000:1:2",
                })),
                [],
            );
        }
        expect(chatStore.chatHasUnackedWork(ref)).toBe(false);
        await finishDisplay();
        expect(target.querySelector(".chattext")?.textContent?.trim()).toBe("Older user. two");
        expect(attempts).toHaveBeenCalledTimes(2);
        expect(chatStore.chatWindow(ref)).toBeUndefined();
    },
);

it.each(["stream", "unacknowledged edit"] as const)("defers style history reads until %s settles", async (work) => {
    vi.spyOn(globalThis, "requestAnimationFrame").mockReturnValue(0);
    const source = `<risu-style>${Buffer.from('.proof { --history: "{{previouschatlog::0}}"; }').toString("hex")}</risu-style>`;
    const fixture = await windowedRow(source);
    if (work === "stream")
        chatStore.applyServerGeneration(ref, {
            jobId: "history-reader",
            messageId: "message",
            generationId: "style-history",
            text: source,
            seq: 1,
        });
    else chatStore.setMessageText(ref, "held-user", "Held user.");
    await render("off", { message: source, idx: 1 });
    await finishDisplay();
    expect(target.querySelector(".chattext style")?.textContent).toContain('"Held user."');
    expect.soft(fixture.fullReads()).toBe(0);
    for (const chunk of ["one", "two"]) {
        instance.updateRow({ message: `${source}${chunk}` });
        await finishDisplay();
        expect(target.querySelector(".chattext style")?.textContent).toContain('"Held user."');
    }
    expect.soft(fixture.fullReads()).toBe(0);
    if (work === "stream") chatStore.endServerJob("history-reader");
    else {
        const pending = chatStore.takeChatWork(new Set());
        chatStore.ackChatWork(
            pending,
            pending.groups.map((group) => ({
                characterId: group.characterId,
                id: group.chatId,
                revision: "00000000-0000-0000-0000-000000000000:1:2",
            })),
            [],
        );
        expect(chatStore.chatHasUnackedWork(ref)).toBe(false);
    }
    // Drain both controlled frames used by settled display recovery.
    flushSync();
    await vi.advanceTimersByTimeAsync(16);
    flushSync();
    await vi.advanceTimersByTimeAsync(16);
    await finishDisplay();
    expect(target.querySelector(".chattext style")?.textContent).toContain('"Older user."');
    expect(fixture.fullReads()).toBe(1);
});

it("retries a refused history load when the held window changes without a new text chunk", async () => {
    const source = "{{previouschatlog::0}}";
    const fixture = await windowedRow(source);
    fixture.holdFullRead(async () => {
        throw new Error("The complete chat is waiting for local writes to settle");
    });
    await render("off", { message: source, idx: 1 });
    await finishDisplay();
    expect(target.querySelector(".chattext")?.textContent?.trim()).toBe("Held user.");
    expect(fixture.fullReads()).toBe(1);
    fixture.holdFullRead(async () => {});
    await fixture.page(1, 1, true);
    await finishDisplay();
    expect(target.querySelector(".chattext")?.textContent?.trim()).toBe("Older user.");
    expect(fixture.fullReads()).toBe(2);
    expect(chatStore.chatWindow(ref)).toBeUndefined();
});

it("updates finished display HTML once a history-dependent pre-pass becomes ready and preserves it across remounts", async () => {
    const source = "Finished history readiness {{previouschatlog::0}}";
    const fixture = await windowedRow(source);
    chatStore.setMessageText(ref, "held-user", "Held user.");
    const body = () => target.querySelector(".chattext")?.textContent?.trim();
    async function remount() {
        await unmount(instance);
        rowMounted = false;
        await render("off", { message: source, idx: 1 });
        await finishDisplay();
    }

    await render("off", { message: source, idx: 1 });
    await finishDisplay();
    expect(body()).toBe("Finished history readiness Held user.");
    expect(chatStore.chatWindow(ref)?.hasOlder).toBe(true);
    await remount();
    expect(body()).toBe("Finished history readiness Held user.");

    const pending = chatStore.takeChatWork(new Set());
    chatStore.ackChatWork(
        pending,
        pending.groups.map((group) => ({
            characterId: group.characterId,
            id: group.chatId,
            revision: "00000000-0000-0000-0000-000000000000:1:2",
        })),
        [],
    );
    await finishDisplay();
    expect(body()).toBe("Finished history readiness Older user.");
    expect(chatStore.chatWindow(ref)).toBeUndefined();
    expect(fixture.fullReads()).toBeGreaterThan(0);
    const settledHtml = target.querySelector(".chattext")?.innerHTML;
    await remount();
    expect(body()).toBe("Finished history readiness Older user.");
    expect(target.querySelector(".chattext")?.innerHTML).toBe(settledHtml);
});

function svgAttributes(element: Element) {
    return Object.fromEntries(Array.from(element.attributes, ({ name, value }) => [name, value]));
}

async function expectActionIcon(
    selector: string,
    Icon: Component<{ size?: number; class?: string }>,
    iconClasses: string,
    size?: number,
    buttonIconClass?: string,
) {
    const button = target.querySelector<HTMLButtonElement>(selector)!;
    expect(button, selector).not.toBeNull();
    const svg = button.querySelector(`svg.${iconClasses.split(" ")[0]}`)!;
    expect(svg, `${selector} ${iconClasses}`).not.toBeNull();
    expect(svgAttributes(svg)).toMatchObject({
        class: ["lucide", iconClasses, "lucide-icon", buttonIconClass].filter(Boolean).join(" "),
        width: String(size ?? 24),
        height: String(size ?? 24),
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "2",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "aria-hidden": "true",
    });

    const reference = document.createElement("div");
    const icon = mount(Icon, { target: reference, props: { size, class: buttonIconClass } });
    try {
        flushSync();
        const expected = reference.querySelector("svg")!;
        const shapes = (element: Element) =>
            Array.from(element.children, (child) => [child.localName, svgAttributes(child)]);
        expect(svgAttributes(svg)).toEqual(svgAttributes(expected));
        expect(shapes(svg)).toEqual(shapes(expected));
    } finally {
        await unmount(icon);
    }
    return button;
}

it("keeps the row action icons' Lucide markup and the buttons' click behavior", async () => {
    const onReroll = vi.fn();
    const unReroll = vi.fn();
    const onToggleFirstMessageDisabled = vi.fn();
    await render("off", {
        firstMessage: true,
        onToggleFirstMessageDisabled,
        candidateCarrier: true,
        candidateCount: 2,
        onReroll,
        unReroll,
    });

    const copy = await expectActionIcon(".button-icon-copy", Copy, "lucide-copy", 20);
    await expectActionIcon(".button-icon-remove", TrashIcon, "lucide-trash lucide-trash-2", 20);
    await expectActionIcon(".button-icon-edit", Pencil, "lucide-pencil", 20);
    await expectActionIcon(".button-icon-translate", Languages, "lucide-languages");
    const previous = await expectActionIcon(".button-icon-unreroll", ArrowLeft, "lucide-arrow-left", 22);
    const next = await expectActionIcon(".button-icon-reroll", ArrowRight, "lucide-arrow-right", 22);
    const toggle = await expectActionIcon("[data-toggle-first-message]", Eye, "lucide-eye", 18);

    const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
    copy.click();
    previous.click();
    next.click();
    toggle.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenCalledOnce();
    const [item] = write.mock.calls[0][0];
    expect(await (await item.getType("text/plain")).text()).toBe(message);
    expect(unReroll).toHaveBeenCalledOnce();
    expect(onReroll).toHaveBeenCalledOnce();
    expect(onToggleFirstMessageDisabled).toHaveBeenCalledOnce();
});

it.each([
    "windowed",
    "delimited name",
    "trashed",
    "deleted",
    "changed selection",
    "missing point",
    "declined read",
] as const)("the branch link folds only the loaded source at its branch point (%s)", async (state) => {
    const source = { chaId: ref.chaId, chatId: "source" };
    const branch = JSON.parse(JSON.stringify(findChat(ref)!)) as ChatRecord;
    const old = {
        ...branch,
        id: source.chatId,
        name: state === "delimited name" ? "Story::Chapter 2" : "Source",
        message: [
            ...(state === "missing point" ? [] : branch.message),
            ...Array.from({ length: 100 }, (_, i) => ({
                role: "user" as const,
                chatId: `later-${i}`,
                data: "Later",
            })),
        ],
    };
    const server = await StoreBackedServer.create();
    onTestFinished(() => {
        server.close();
        globalApi.chatFoldedState.data = null;
    });
    const kind = server.kind("characters");
    server.store.applyChanges({
        ops: [{ kind, id: ref.chaId, baseRevision: null, data: { chaId: ref.chaId, name: "Owner" } }],
        chats: [
            {
                characterId: ref.chaId,
                chatId: source.chatId,
                baseRevision: null,
                ops: [{ op: "create", chat: old }],
            },
        ],
    });
    const boot = server.store.readKinds([kind], { chatSummaries: true });
    const summary = boot.chatSummaries![0];
    const branchRecord = {
        characterId: ref.chaId,
        id: ref.chatId,
        revision: summary.revision,
        trashedAt: null,
        data: branch,
    };
    const listed =
        state === "deleted"
            ? [branchRecord]
            : [branchRecord, { ...summary, trashedAt: state === "trashed" ? 1 : null }];
    const orders = [{ characterId: ref.chaId, revision: summary.revision, ids: listed.map((entry) => entry.id) }];
    chatStore.forgetCharacter(ref.chaId, { discard: true });
    chatStore.seedChats(listed, orders);
    chatStore.assembleChats(characterList(), listed, orders);
    selectChat(ref.chaId, ref.chatId);
    globalApi.chatFoldedState.data = null;
    const gate = deferred<void>();
    vi.spyOn(serverAuth, "authFetch").mockImplementation(async (path, init) => {
        await gate.promise;
        return server.fetch(path, init);
    });
    await render("off", {
        isComment: true,
        message: `{{specialcomment::branchedfrom::source::${old.name}::message::}}`,
    });
    if (state === "declined read") vi.spyOn(chatStore, "loadChatWindow").mockResolvedValue(false);
    vi.mocked(alertError).mockClear();
    vi.mocked(alertNormal).mockClear();
    const link = target.querySelector<HTMLButtonElement>("button:has(svg.lucide-git-branch)")!;
    const title = link.textContent?.trim();
    link.click();
    if (state === "changed selection") selectCharacter(null);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    if (state === "windowed" || state === "delimited name") {
        expect(chatStore.currentChatRef()).toEqual(source);
        expect(globalApi.chatFoldedStateMessageIndex.index).toBe(0);
        expect(chatStore.chatWindow(source)?.hasNewer).toBe(true);
        expect(title).toBe(language.branchedText.replace("{}", old.name));
    } else {
        expect(globalApi.chatFoldedState.data).toBeNull();
        expect(chatStore.currentChatRef()).toEqual(state === "changed selection" ? null : ref);
        if (state === "missing point") expect(alertNormal).toHaveBeenCalledWith(language.messageSearch.messageGone);
        if (state === "declined read") {
            expect(alertError).toHaveBeenCalledOnce();
            expect(alertNormal).not.toHaveBeenCalled();
        }
    }
    expect(chatStore.hasChatPin(source)).toBe(false);
});

it("keeps the branch link's Lucide icon and its inline classes in order", async () => {
    await render("off", { isComment: true, message: "{{specialcomment::branchedfrom::chat::Source::message::}}" });
    const branch = await expectActionIcon(
        "button:has(svg.lucide-git-branch)",
        GitBranch,
        "lucide-git-branch",
        20,
        "inline-block mr-1",
    );
    expect(branch.textContent?.trim()).toBe(language.branchedText.replace("{}", "Source"));
});

it("renders parsed HTML before, during, and after streaming and reparses the prefix on a later stream", async () => {
    let speaker = "Before";
    vi.spyOn(parser, "risuChatParserForDisplay").mockImplementation((text) =>
        text.replaceAll("Speaker", `**${speaker}**`),
    );
    const source = "Speaker\n\n*A reply*";
    const body = () => Array.from(target.querySelectorAll(".chattext p"), (paragraph) => paragraph.innerHTML);

    await render("balanced", { message: source });
    expect(body()).toEqual(["<strong>Before</strong>", "<em>A reply</em>"]);

    speaker = "Streaming";
    streamRow("balanced", source);
    instance.updateRow({ message: source, rawStreamingText: source, isOptimizedStreamingMessage: true });
    await finishDisplay();
    expect(body()).toEqual(["<strong>Streaming</strong>", "<em>A reply</em>"]);

    speaker = "Finished";
    chatStore.endServerJob("row");
    instance.updateRow({ isOptimizedStreamingMessage: false });
    await finishDisplay();
    expect(body()).toEqual(["<strong>Finished</strong>", "<em>A reply</em>"]);

    speaker = "Continuing";
    const continuation = `${source} continues.`;
    streamRow("balanced", continuation);
    instance.updateRow({ message: continuation, rawStreamingText: continuation, isOptimizedStreamingMessage: true });
    await finishDisplay();
    expect(body()).toEqual(["<strong>Continuing</strong>", "<em>A reply</em> continues."]);
});

function clickCopy() {
    target.querySelector<HTMLButtonElement>(".button-icon-copy")!.click();
}

function captureClipboard() {
    const copied: { plain?: string; html?: string } = {};
    const write = vi.spyOn(navigator.clipboard, "write").mockImplementation(async ([item]) => {
        copied.plain = await (await item.getType("text/plain")).text();
        copied.html = await (await item.getType("text/html")).text();
    });
    const fallback = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    return { copied, write, fallback };
}

it("starts both clipboard representations in the click while Markdown is still pending", async () => {
    await render();
    const parsing = deferred<string>();
    vi.spyOn(parser, "ParseMarkdown").mockReturnValueOnce(parsing.promise);
    const { write, copied, fallback } = captureClipboard();
    clickCopy();
    expect(write).toHaveBeenCalledOnce();
    expect(copied.html).toBeUndefined();
    parsing.resolve("<p>formatted</p>");
    await vi.advanceTimersByTimeAsync(0);
    expect(copied.plain).toBe(message);
    expect(copied.html).toContain("formatted");
    expect(fallback).not.toHaveBeenCalled();
    expect(alertStore.status()).toBeNull();
});

it("finishes rich copy after image decode failure and still embeds the next image", async () => {
    await render();
    vi.spyOn(parser, "ParseMarkdown").mockResolvedValueOnce('<p>body</p><img src="/bad"><img src="/good">');
    const fetchImage = vi.spyOn(globalApi, "fetchFileSrc").mockImplementation(async () => new Response("image"));
    const release = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(URL, "createObjectURL").mockReturnValueOnce("blob:bad").mockReturnValueOnce("blob:good");
    vi.stubGlobal(
        "Image",
        class {
            onload?: () => void;
            onerror?: () => void;
            set src(url: string) {
                if (url === "blob:good") this.onload?.();
                else this.onerror?.();
            }
        },
    );
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
        drawImage,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,AQ==");
    const { copied, fallback } = captureClipboard();
    clickCopy();
    await vi.advanceTimersByTimeAsync(10);
    expect(fetchImage).toHaveBeenCalledTimes(2);
    expect(drawImage).toHaveBeenCalledOnce();
    expect(release.mock.calls).toEqual([["blob:bad"], ["blob:good"]]);
    expect(copied.html).toContain("body");
    expect(copied.html).toContain("data:image/jpeg;base64,AQ==");
    expect(copied.html).not.toContain("/bad");
    expect(copied.plain).toBe(message);
    expect(fallback).not.toHaveBeenCalled();
    expect(alertStore.status()).toBeNull();
});

it("rich copy fetches pictures from allowed servers only, and leaves no trace of the others", async () => {
    updateCharacter(ref.chaId, { remoteMedia: { allowed: ["a.example"], refused: [] } });
    const pictures = '<img src="https://a.example/1.png"><img src="https://b.example/2.png">';
    await render("off", { message: `${pictures}<p style="background:url(https://b.example/3.png)">body</p>` });
    const fetchImage = vi.spyOn(globalApi, "fetchFileSrc").mockResolvedValue(new Response(null, { status: 404 }));
    const { copied } = captureClipboard();
    clickCopy();
    await vi.advanceTimersByTimeAsync(10);
    expect(fetchImage.mock.calls.filter(([src]) => src !== "data:,").map(([src]) => src)).toEqual([
        "https://a.example/1.png",
    ]);
    expect(copied.html).toContain("body");
    expect(copied.html).not.toMatch(/held|b\.example/);
});

it.each(["body", "portrait", "persona"])("bounds %s image reads even when the fetch ignores abort", async (kind) => {
    if (kind !== "body") updateCharacter(ref.chaId, { image: "/portrait" });
    if (kind === "persona") {
        settings.personas = [{ id: "me", name: "Persona", personaPrompt: "", icon: "/persona" }];
        setChatMeta(ref, { personaId: "me" });
    }
    vi.spyOn(globalApi, "getFileSrc").mockImplementation(async (path) => path);
    await render("off", { role: kind === "persona" ? "user" : "char" });
    vi.spyOn(parser, "ParseMarkdown").mockResolvedValueOnce(kind === "body" ? '<img src="/body">' : "<p>text</p>");
    const read = deferred<Response>();
    const fetchImage = vi.spyOn(globalApi, "fetchFileSrc").mockReturnValue(read.promise);
    const { copied, fallback, write } = captureClipboard();
    clickCopy();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImage).toHaveBeenCalledOnce();
    expect(fetchImage.mock.calls[0][0]).toBe(window.location.origin + "/" + kind);
    expect(alertStore.status()?.type).toBe("wait");
    await vi.advanceTimersByTimeAsync(10_001);
    expect(alertStore.status()).toBeNull();
    expect(fetchImage.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(copied.plain).toBe(message);
    expect(copied.html).toContain(message);
    expect(fallback).not.toHaveBeenCalled();
    read.resolve(new Response("late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenCalledOnce();
});

it("cancels the pending clipboard data without writing a fallback", async () => {
    await render();
    vi.spyOn(parser, "ParseMarkdown").mockResolvedValueOnce('<img src="/pending">');
    const fetchImage = vi.spyOn(globalApi, "fetchFileSrc").mockReturnValue(new Promise<Response>(() => {}));
    const { copied, fallback } = captureClipboard();
    clickCopy();
    await vi.advanceTimersByTimeAsync(0);
    const status = alertStore.status();
    expect(status?.onCancel).toBeTypeOf("function");
    status!.onCancel!();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImage.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(copied.html).toBeUndefined();
    expect(fallback).not.toHaveBeenCalled();
    expect(alertStore.status()).toBeNull();
});

it("does not replace a newer wait with a late rich copy success notice", async () => {
    await render();
    vi.mocked(alertNormal).mockClear();
    const write = deferred<void>();
    vi.spyOn(navigator.clipboard, "write").mockReturnValue(write.promise);
    clickCopy();
    const newer = { type: "wait", msg: "Loading chat" } as const;
    alertStore.set(newer);
    write.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(alertNormal).not.toHaveBeenCalled();
    expect(alertStore.status()).toBe(newer);
});

it("reports a timeout before the raw stream has supplied any text", async () => {
    const source = "{{previous_chat_log::0}}";
    const fixture = await windowedRow(source);
    const release = deferred<void>();
    fixture.holdFullRead(() => release.promise);
    await render("strong", { message: source, rawStreamingText: source, idx: 1, isOptimizedStreamingMessage: true });
    const { copied, write, fallback } = captureClipboard();
    vi.mocked(alertError).mockClear();
    clickCopy();
    await vi.advanceTimersByTimeAsync(10_001);
    expect(alertStore.status()).toBeNull();
    expect(alertError).toHaveBeenCalledOnce();
    release.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(copied.plain).toBeUndefined();
    expect(write).toHaveBeenCalledOnce();
    expect(fallback).not.toHaveBeenCalled();
});

// Chat rows also show chats that are not selected, so each row reads the chat in its `chatRef`.
it("shows its own chat's message id, bookmark, message time and CBS role while another chat is selected", async () => {
    const other = { chaId: ref.chaId, chatId: "other" };
    const clock = (seconds: number) => Date.UTC(2024, 0, 2, 3, 4, seconds);
    chatStore.patchMessage(ref, "message", { time: clock(11) });
    chatStore.createChat(ref.chaId, {
        ...findChat(ref)!,
        id: other.chatId,
        bookmarks: ["other-message"],
        message: [{ role: "user", chatId: "other-message", data: "{{role}}", time: clock(56) }],
    });
    selectChat(ref.chaId, ref.chatId);
    settings.ui.enableBookmark = true;
    await render("off", { chatRef: other, messageId: "other-message", message: "{{role}}", role: undefined });
    expect(chatStore.currentChatRef()).toEqual(ref);

    expect(target.querySelector<HTMLElement>(".risu-chat")!.dataset.chatId).toBe("other-message");
    expect(target.querySelector(".chattext")?.textContent?.trim()).toBe("user");
    // The bookmark button is in the row's menu.
    target.querySelector<HTMLButtonElement>(".button-icon-menu")!.click();
    await vi.advanceTimersByTimeAsync(0);
    const menu = mount(PopupList, { target });
    onTestFinished(async () => {
        await unmount(menu);
        popupStore.children = null;
        popupStore.openId = 0;
    });
    flushSync();
    const bookmarked = () => target.querySelector(".button-icon-bookmark")!.classList.contains("text-yellow-400");
    expect(bookmarked()).toBe(true);
    setChatMeta(other, { bookmarks: [] });
    setChatMeta(ref, { bookmarks: ["other-message"] });
    flushSync();
    expect(bookmarked()).toBe(false);

    settings.ui.theme = "mobilechat";
    await finishDisplay();
    // The seconds do not depend on the time zone.
    expect(target.querySelector("p + span")?.textContent?.trim()).toMatch(/\b56$/);
});

it("labels a playground chat's row by its own message's role while another character's chat is selected", async () => {
    const playground = { chaId: "§playground", chatId: "playground" };
    addCharacter({
        chaId: playground.chaId,
        name: "Playground",
        chats: [
            {
                id: playground.chatId,
                name: "Playground",
                note: "",
                localLore: [],
                message: [{ role: "user", chatId: "asked", data: "Question" }],
            },
        ],
    });
    selectChat(ref.chaId, ref.chatId);
    selectCharacter(ref.chaId);
    await render("off", { chatRef: playground, messageId: "asked", message: "Question", name: "Sender" });
    expect(chatStore.currentChatRef()).toEqual(ref);
    const badge = () => target.querySelector(".flexium.items-center.chat-width > .chat-width")?.textContent?.trim();
    expect(badge()).toBe("User");
    chatStore.patchMessage(playground, "asked", { role: "char" });
    flushSync();
    expect(badge()).toBe("Assistant");
});

it("has an empty message id without a chat of its own, even while a chat is selected", async () => {
    await render("off", { chatRef: null });
    expect(chatStore.currentChatRef()).toEqual(ref);
    expect(target.querySelector<HTMLElement>(".risu-chat")!.dataset.chatId).toBe("");
});

it.each([
    { outcome: "requests nothing", during: "the character is replaced under the same id" },
    { outcome: "requests nothing", during: "the row is destroyed" },
    { outcome: "requests the translation", during: "nothing changes" },
])("a confirmed retranslation $outcome when $during during the dialog", async ({ outcome, during }) => {
    setChatMeta(ref, { autoTranslate: true });
    const request = vi.spyOn(storedTranslation, "requestStoredTranslation").mockResolvedValue(true);
    const answer = deferred<boolean>();
    vi.mocked(alertConfirm).mockClear().mockReturnValueOnce(answer.promise);
    await render();
    [...target.querySelectorAll("button")]
        .find((button) => button.textContent?.includes(language.retranslate))!
        .click();
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(language.retranslateConfirm);

    if (during.startsWith("the character")) {
        const data = JSON.parse(JSON.stringify(findChat(ref)!));
        chatStore.forgetCharacter(ref.chaId, { discard: true });
        chatStore.assembleChats(
            characterList(),
            [{ characterId: ref.chaId, id: ref.chatId, revision: "r1", trashedAt: null, data }],
            [{ characterId: ref.chaId, revision: "o1", ids: [ref.chatId] }],
        );
        selectChat(ref.chaId, ref.chatId);
        flushSync();
    } else if (during.startsWith("the row")) {
        await unmount(instance);
        rowMounted = false;
    }
    answer.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    // The question was about the translation the row showed.
    const replaces = textHash("번역");
    expect(request.mock.calls).toEqual(
        outcome === "requests nothing" ? [] : [[ref, "message", { force: true, replaces }]],
    );
});

/**
 * The greeting with its translations in the browser cache, by the text they translate, the first one shown. The
 * test holds the model's answers. The chat's `autoTranslate` turns the translation on, else a press does.
 */
async function translatedGreeting(
    cached: Record<string, string>,
    greeting = Object.keys(cached)[0],
    autoTranslate = false,
    props: Partial<ComponentProps<typeof Chat>> = { messageId: undefined, idx: -1, firstMessage: true },
) {
    const entries = new Map<string, unknown>(
        Object.entries(cached).map(([text, translation]) => [llmTranslationCacheKey(text), translation]),
    );
    vi.spyOn(LLMCacheStorage, "getItem").mockImplementation(async (key) => (entries.get(key) ?? null) as never);
    vi.spyOn(LLMCacheStorage, "setItem").mockImplementation(async (key, value) => {
        entries.set(key, value);
        return value;
    });
    const sent: { signal: AbortSignal | null; answer: (text: string, endReason?: "length") => void }[] = [];
    vi.spyOn(requests, "requestChatData").mockImplementation(
        (_arg, _model, signal = null) =>
            new Promise((resolve) => {
                sent.push({
                    signal,
                    answer: (result, endReason) =>
                        resolve({ type: "success", result, ...(endReason && { endReason }) }),
                });
            }),
    );
    vi.mocked(alertConfirm).mockResolvedValue(true);
    onTestFinished(() => void vi.mocked(alertConfirm).mockReset().mockResolvedValue(false));
    setChatMeta(ref, { autoTranslate });
    const drawn = render("off", { message: greeting, ...props });
    // An automatic translation holds the first render until the test answers it.
    if (!autoTranslate) await drawn;

    const settle = async () => {
        // A finished retranslation ends on a 10 ms timer, and the row then renders once more.
        for (let i = 0; i < 4; i++) {
            await vi.advanceTimersByTimeAsync(10);
            flushSync();
        }
    };
    const toggle = async () => {
        target.querySelector<HTMLButtonElement>(".button-icon-translate")!.click();
        await settle();
    };
    await (autoTranslate ? settle() : toggle());
    return {
        sent,
        settle,
        toggle,
        text: () => target.querySelector(".chattext")?.textContent?.trim(),
        cached: (text: string) => readLLMCacheEntry(llmTranslationCacheKey(text)),
        async press(label: string) {
            const button = [...target.querySelectorAll("button")].find((button) => button.textContent?.includes(label));
            expect(button?.disabled).toBe(false);
            button!.click();
            await settle();
        },
    };
}

it("asks before it retranslates a greeting and keeps the translation on a no", async () => {
    const row = await translatedGreeting({ "First greeting": "고친 번역" });
    vi.mocked(alertConfirm).mockClear().mockResolvedValueOnce(false);
    await row.press(language.retranslate);
    expect(row.sent).toEqual([]);
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(language.retranslateConfirm);
    expect(await row.cached("First greeting")).toBe("고친 번역");
    expect(row.text()).toBe("고친 번역");
});

it.each([
    { when: "before the press", requests: 0 },
    { when: "while the question is open", requests: 0 },
    { when: "while the new one is requested", requests: 1 },
])("keeps a correction of a greeting's translation that another tab stores $when", async ({ when, requests }) => {
    const row = await translatedGreeting({ "First greeting": "첫 번역" });
    // This tab is not told of a write by another one.
    const correct = () => LLMCacheStorage.setItem(llmTranslationCacheKey("First greeting"), "고친 번역");
    const question = deferred<boolean>();
    vi.mocked(alertConfirm).mockReturnValueOnce(question.promise);
    if (when === "before the press") await correct();
    await row.press(language.retranslate);
    if (when === "while the question is open") {
        await correct();
        // Rendered again behind the question, the row shows a text that the question was not about.
        ReloadGUIPointer.update((value) => value + 1);
        await row.settle();
    }
    question.resolve(true);
    await row.settle();
    expect(row.sent).toHaveLength(requests);
    if (when === "while the new one is requested") {
        await correct();
        row.sent[0].answer("새 번역");
        await row.settle();
    }
    expect(await row.cached("First greeting")).toBe("고친 번역");
    expect(row.text()).toBe("고친 번역");
    // The translator is loaded with the real alerts. The next one can come only some time after this one closes.
    expect(get(alertStore)).toMatchObject({ type: "error", msg: language.translationEditPreserved });
    alertStore.set({ type: "none", msg: "" });
    await vi.advanceTimersByTimeAsync(1000);

    // The next question is about the correction, which the row shows now.
    await row.press(language.retranslate);
    row.sent.at(-1)!.answer("새 번역");
    await row.settle();
    expect(row.sent).toHaveLength(requests + 1);
    expect(row.text()).toBe("새 번역");
    expect(get(alertStore).type).toBe("none");
});

it("keeps a correction that another tab stores while a paragraph of the old translation is edited", async () => {
    vi.stubGlobal(
        "IntersectionObserver",
        class {
            constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
            observe() {
                this.callback([{ isIntersecting: true }]);
            }
            disconnect() {}
        },
    );
    settings.ui.enableBlockPartialEdit = true;
    settings.memoryTranslateMedia.llmTranslationTarget = "rendered";
    const row = await translatedGreeting({ [message]: "첫 번역" }, message, false, {});
    expect(row.text()).toBe("첫 번역");
    vi.spyOn(document, "elementFromPoint").mockImplementation(() => target.querySelector(".chattext p"));
    const field = () => document.querySelector<HTMLTextAreaElement>(".partial-edit-textarea");
    const edit = async (text: string) => {
        document.dispatchEvent(new MouseEvent("mousemove", { clientX: 5, clientY: 5 }));
        await row.settle();
        document.querySelector<HTMLButtonElement>(".partial-edit-btn-edit")!.click();
        await row.settle();
        const opened = field()!.value;
        field()!.value = text;
        field()!.dispatchEvent(new Event("input", { bubbles: true }));
        return opened;
    };
    const press = async (button: "save" | "cancel") => {
        document.querySelector<HTMLButtonElement>(`.partial-edit-modal .partial-edit-${button}-btn`)!.click();
        await row.settle();
    };
    vi.mocked(alertError).mockClear();

    expect(await edit("내 번역")).toBe("첫 번역");
    // This tab is not told of a write by another one.
    await LLMCacheStorage.setItem(llmTranslationCacheKey(message), "고친 번역");
    await press("save");
    expect(await row.cached(message)).toBe("고친 번역");
    expect(alertError).toHaveBeenCalledExactlyOnceWith(language.translationEditStale);
    expect(field()?.value).toBe("내 번역");
    expect(row.text()).toBe("고친 번역");

    // Opened again, the editor has the correction, and its save counts.
    await press("cancel");
    expect(await edit("내 번역")).toBe("고친 번역");
    await press("save");
    expect(field()).toBeNull();
    expect(await row.cached(message)).toBe("내 번역");
    expect(row.text()).toBe("내 번역");
    expect(alertError).toHaveBeenCalledOnce();
});

it("retranslates nothing when another greeting is shown while the question is open", async () => {
    const row = await translatedGreeting({ "First greeting": "첫 번역", "Second greeting": "고친 둘째 번역" });
    const question = deferred<boolean>();
    vi.mocked(alertConfirm).mockReturnValueOnce(question.promise);
    await row.press(language.retranslate);
    instance.updateRow({ message: "Second greeting" });
    await row.settle();
    question.resolve(true);
    await row.settle();
    expect(row.sent).toEqual([]);
    expect(row.text()).toBe("고친 둘째 번역");
    // The yes does not wait for the way back either.
    instance.updateRow({ message: "First greeting" });
    await row.settle();
    expect(row.sent).toEqual([]);
});

it("ends a running retranslation of a greeting when its translation is corrected by hand", async () => {
    const row = await translatedGreeting({ "First greeting": "첫 번역" });
    expect(row.text()).toBe("첫 번역");
    await row.press(language.retranslate);
    expect(row.sent).toHaveLength(1);

    await row.press(language.editTranslation);
    const editor = target.querySelector("textarea")!;
    editor.value = "고친 번역";
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    await row.press(language.editTranslationSave);

    expect(row.sent[0].signal?.aborted).toBe(true);
    expect(row.sent).toHaveLength(1);
    expect(await row.cached("First greeting")).toBe("고친 번역");
    expect(row.text()).toBe("고친 번역");
});

it("drops a running retranslation when another greeting is shown, also for the way back", async () => {
    const row = await translatedGreeting({ "First greeting": "첫 번역", "Second greeting": "고친 둘째 번역" });
    await row.press(language.retranslate);
    expect(row.sent).toHaveLength(1);

    instance.updateRow({ message: "Second greeting" });
    await row.settle();
    expect(row.sent[0].signal?.aborted).toBe(true);
    expect(row.text()).toBe("고친 둘째 번역");
    instance.updateRow({ message: "First greeting" });
    await row.settle();
    expect(row.text()).toBe("첫 번역");
    expect(row.sent).toHaveLength(1);
});

it("drops a running retranslation when the target language changes", async () => {
    const row = await translatedGreeting({ "First greeting": "첫 번역" });
    await row.press(language.retranslate);
    expect(row.sent).toHaveLength(1);

    settings.memoryTranslateMedia.translator = "ja";
    void LLMCacheStorage.setItem(llmTranslationCacheKey("First greeting"), "直した訳");
    await row.settle();
    expect(row.text()).toBe("直した訳");
    expect(row.sent).toHaveLength(1);
});

it.each([
    {
        left: "another greeting",
        leave: () => instance.updateRow({ message: "Second greeting" }),
        comeBack: () => instance.updateRow({ message: "First greeting" }),
    },
    {
        left: "another language",
        leave: () => (settings.memoryTranslateMedia.translator = "ja"),
        comeBack: () => (settings.memoryTranslateMedia.translator = "ko"),
    },
])("sends no second retranslation on the way back from $left that is still untranslated", async (visit) => {
    const row = await translatedGreeting({ "First greeting": "첫 번역" });
    await row.press(language.retranslate);
    expect(row.sent).toHaveLength(1);

    visit.leave();
    await row.settle();
    // What is shown now has its own first translation on the way.
    expect(row.sent.map(({ signal }) => signal?.aborted)).toEqual([true, false]);
    visit.comeBack();
    await row.settle();
    expect(row.text()).toBe("첫 번역");
    expect(row.sent).toHaveLength(2);
});

it.each([
    { meanwhile: "it renders again", during: [() => ReloadGUIPointer.update((value) => value + 1)] },
    {
        meanwhile: "a chat variable changes its text and back",
        during: ["grey", "clear"].map((sky) => () => chatStore.mergeChatMeta(ref, "scriptstate", { $sky: sky })),
    },
])("finishes a running retranslation of a greeting when $meanwhile", async ({ during }) => {
    chatStore.mergeChatMeta(ref, "scriptstate", { $sky: "clear" });
    const row = await translatedGreeting({ "The sky is clear.": "하늘이 맑다." }, "The sky is {{getvar::sky}}.");
    expect(row.text()).toBe("하늘이 맑다.");
    await row.press(language.retranslate);
    expect(row.sent).toHaveLength(1);

    for (const step of during) {
        step();
        await row.settle();
    }
    row.sent.at(-1)!.answer("맑은 하늘이다.");
    await row.settle();
    expect(row.text()).toBe("맑은 하늘이다.");
    expect(await row.cached("The sky is clear.")).toBe("맑은 하늘이다.");
});

it("ends a running retranslation when the translation is turned off", async () => {
    const row = await translatedGreeting({ "First greeting": "첫 번역" });
    await row.press(language.retranslate);
    expect(row.sent).toHaveLength(1);

    target.querySelector<HTMLButtonElement>(".button-icon-translate")!.click();
    await row.settle();
    expect(row.sent[0].signal?.aborted).toBe(true);
    expect(row.sent).toHaveLength(1);
    expect(row.text()).toBe("First greeting");
});

it.each([
    ["automatic", true],
    ["asked for", false],
])("requests a cut off translation that was %s again after a press or a changed setting only", async (_label, auto) => {
    const row = await translatedGreeting({}, "First greeting", auto);
    const redraw = async () => {
        ReloadGUIPointer.update((value) => value + 1);
        await row.settle();
    };
    const expectCutOff = async (sent: number) => {
        expect(row.sent).toHaveLength(sent);
        row.sent[sent - 1].answer("첫 번", "length");
        await row.settle();
        await redraw();
        expect(row.sent).toHaveLength(sent);
        expect(row.text()).toBe("First greeting");
    };
    await expectCutOff(1);

    await row.toggle();
    expect(row.sent).toHaveLength(1);
    await row.toggle();
    await expectCutOff(2);

    await row.press(language.retranslate);
    await expectCutOff(3);

    settings.translatorPresets.items[0].steps[0].maxResponse += 1000;
    await redraw();
    expect(row.sent).toHaveLength(4);
    row.sent[3].answer("첫 번역");
    await row.settle();
    expect(row.text()).toBe("첫 번역");
});

it("retranslates a greeting once and shows the new translation", async () => {
    const row = await translatedGreeting({ "First greeting": "첫 번역" });
    vi.mocked(alertConfirm).mockClear();
    await row.press(language.retranslate);
    await row.press(language.retranslate);
    expect(alertConfirm).toHaveBeenCalledTimes(1);
    row.sent[0].answer("새 번역");
    await row.settle();

    expect(row.text()).toBe("새 번역");
    expect(await row.cached("First greeting")).toBe("새 번역");
    expect(row.sent).toHaveLength(1);
});

it("shows the truncated badge when messageGenerationInfo.truncated is true even with requestInfoInsideChat off", () => {
    settings.ui.requestInfoInsideChat = false;
    rowMounted = true;
    instance = mount(Chat, {
        target,
        props: {
            message: message,
            role: "char",
            idx: 0,
            messageId: "message",
            displayedChat: ref,
            messageGenerationInfo: { truncated: true, stopReason: "length" },
            img: "",
            name: "Owner",
            largePortrait: false,
            isLastMemory: false,
        } as ComponentProps<typeof Chat>,
    });
    flushSync();
    const badge = target.querySelector("[data-truncated-badge]");
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toContain(language.truncated);
    expect(badge?.getAttribute("title")).toBe(language.truncatedMessage);
});
