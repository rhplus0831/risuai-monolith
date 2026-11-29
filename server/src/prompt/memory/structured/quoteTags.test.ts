// @vitest-environment node
import { expect, it } from "vitest";
import type { Message } from "../../../../../shared/database.ts";
import { memorySourceText } from "../../../../../shared/structuredMemory.ts";
import { quoteTags } from "./quoteTags.ts";
import type { WriterWindow } from "./window.ts";

it("carves disjoint speech and sentences in prompt order without changing shown text", () => {
    const greeting = 'Welcome home.\r\n  "Stay here."';
    const data =
        "Cara said: “Come 「inside」 now.” Then waited!\r\n" +
        '「Open the gate.」 『Bring the key.』 "Keep watch!"\n' +
        " HP: 10/20\n\tMP: 8/10  \nReady now? 好きでした。 待ちました！ 到着ですか？ Last line.\n" +
        '"No close here\nClosing here"';
    const message: Message = { role: "char", data };
    const window: WriterWindow = {
        greeting: { source: { fmIndex: -1, hash: "greeting" }, text: greeting },
        messages: [message],
        sources: [],
    };
    const tagged = quoteTags(window);
    expect(tagged.greeting).toBe('[s1] Welcome home.\r\n  [q1] "Stay here."');
    expect(tagged.messages).toEqual([
        "[s2] Cara said: [q2] “Come 「inside」 now.” [s3] Then waited!\r\n" +
            '[q3] 「Open the gate.」 [q4] 『Bring the key.』 [q5] "Keep watch!"\n' +
            " [s4] HP: 10/20\n\t[s5] MP: 8/10  \n[s6] Ready now? [s7] 好きでした。 [s8] 待ちました！ [s9] 到着ですか？ [s10] Last line.\n" +
            '[s11] "No close here\n[s12] Closing here"',
    ]);
    expect([...tagged.values]).toEqual([
        ["s1", "Welcome home."],
        ["q1", "Stay here."],
        ["s2", "Cara said:"],
        ["q2", "Come 「inside」 now."],
        ["s3", "Then waited!"],
        ["q3", "Open the gate."],
        ["q4", "Bring the key."],
        ["q5", "Keep watch!"],
        ["s4", "HP: 10/20"],
        ["s5", "MP: 8/10"],
        ["s6", "Ready now?"],
        ["s7", "好きでした。"],
        ["s8", "待ちました！"],
        ["s9", "到着ですか？"],
        ["s10", "Last line."],
        ["s11", '"No close here'],
        ["s12", 'Closing here"'],
    ]);
    expect(tagged.greeting!.replace(/\[[qs]\d+\] /g, "")).toBe(greeting);
    expect(tagged.messages[0]!.replace(/\[[qs]\d+\] /g, "")).toBe(data);
    for (const [tag, value] of tagged.values) {
        expect(memorySourceText(["s1", "q1"].includes(tag) ? greeting : data)).toContain(value);
    }
    expect(quoteTags(window)).toEqual(tagged);
});

it("tags only source-backed segments within the size limits and never offers rejected speech as sentences", () => {
    const long = "x".repeat(301);
    const maximum = "y".repeat(300);
    const data = [
        long,
        `"${long}"`,
        '"  abc  "',
        "12345",
        "An [Image] in a sentence.",
        '"An [Image] in speech."',
        "An {{inlay::picture}} in a sentence.",
        '"An {{inlay::picture}} in speech."',
        "<b>Visible source.</b>",
        '"  abcd  " 123456',
        maximum,
        `"${maximum}"`,
    ].join("\n");
    const shown = data.replaceAll("{{inlay::picture}}", "[Image]").replace(/<\/?b>/g, "");
    const tagged = quoteTags({ messages: [{ role: "char", data }], sources: [] });
    expect(tagged.messages).toEqual([
        shown
            .replace("Visible source.", "[s1] Visible source.")
            .replace('"  abcd  " 123456', '[q1] "  abcd  " [s2] 123456')
            .replace(`\n${maximum}\n"${maximum}"`, `\n[s3] ${maximum}\n[q2] "${maximum}"`),
    ]);
    expect([...tagged.values]).toEqual([
        ["s1", "Visible source."],
        ["q1", "abcd"],
        ["s2", "123456"],
        ["s3", maximum],
        ["q2", maximum],
    ]);
    for (const value of tagged.values.values()) expect(memorySourceText(data)).toContain(value);
    expect(tagged.messages[0]!.replace(/\[[qs]\d+\] /g, "")).toBe(shown);
});

it("preserves a literal tag in the source without reserving its number", () => {
    const data = '[q1]\n"Stay here."';
    const tagged = quoteTags({ messages: [{ role: "char", data }], sources: [] });
    expect(tagged.messages).toEqual(['[q1]\n[q1] "Stay here."']);
    expect([...tagged.values]).toEqual([["q1", "Stay here."]]);
    expect(tagged.values).toEqual(
        quoteTags({ messages: [{ role: "char", data: '"Stay here."' }], sources: [] }).values,
    );
    expect(tagged.messages[0]!.replace('[q1] "', '"')).toBe(data);
});

it("omits unread user text from tags and numbering while retaining the greeting", () => {
    const window: WriterWindow = {
        greeting: { source: { fmIndex: -1, hash: "greeting" }, text: '"Welcome back."' },
        messages: [
            { role: "user", data: '"User secret." User status.' },
            { role: "char", data: '"Stay here." Gate open.' },
        ],
        sources: [],
    };
    expect(quoteTags(window, { omitUserMessages: true })).toEqual({
        greeting: '[q1] "Welcome back."',
        messages: [undefined, '[q2] "Stay here." [s1] Gate open.'],
        values: new Map([
            ["q1", "Welcome back."],
            ["q2", "Stay here."],
            ["s1", "Gate open."],
        ]),
    });
    expect(quoteTags(window, { omitUserMessages: false })).toEqual(quoteTags(window));
    expect([...quoteTags(window).values]).toEqual([
        ["q1", "Welcome back."],
        ["q2", "User secret."],
        ["s1", "User status."],
        ["q3", "Stay here."],
        ["s2", "Gate open."],
    ]);
});
