import fc from "fast-check";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, test, vi } from "vitest";
import type { OpenAIChat } from "../../../../shared/openai.ts";
import { parseChatML } from "../chatML";

vi.mock(import("../parser.svelte"), () => ({
    risuChatParser: (s: string) => s,
}));

const anythingNotToken = fc
    .string({ unit: "grapheme" })
    .filter((s) => s !== "<|im_start|>" && s !== "<|im_sep|>" && s !== "<|im_end|>");
const anyRole = fc.constantFrom("assistant", "system", "user");

test("type-checks standalone and returns shared OpenAI messages", () => {
    const filename = path.resolve("src/ts/parser/chatML.ts");
    const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        allowImportingTsExtensions: true,
        noEmit: true,
        strict: true,
        skipLibCheck: true,
        types: [],
    };
    const host = ts.createCompilerHost(options);
    const getSourceFile = host.getSourceFile;
    const boundaries = new Map([
        [
            path.resolve("src/ts/parser/parser.svelte.ts"),
            "export declare function risuChatParser(text: string, arg: unknown): string;",
        ],
        [
            path.resolve("src/ts/storage/chatStore.svelte.ts"),
            "export interface ChatRef { chaId: string; chatId: string; }",
        ],
        [
            path.resolve("shared/llm/responseChecks.ts"),
            "export declare function stripThoughtsBlock(text: string): { text: string; thoughts: string[] };",
        ],
    ]);
    host.getSourceFile = (file, target, onError, fresh) => {
        const source = boundaries.get(file);
        if (source !== undefined || file === filename) {
            return ts.createSourceFile(file, source ?? readFileSync(file, "utf8"), target, true);
        }
        return getSourceFile(file, target, onError, fresh);
    };
    const program = ts.createProgram([filename], options, host);
    expect(ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))).toEqual(
        [],
    );

    const messages: OpenAIChat[] | null = parseChatML(
        "<|im_start|>system<|im_sep|>Rules<|im_end|><|im_start|>assistant<|im_sep|><Thoughts>Reason</Thoughts>Answer<|im_end|>",
    );
    expect(messages).toEqual([
        { role: "system", content: "Rules", thoughts: [] },
        { role: "assistant", content: "Answer", thoughts: ["Reason"] },
    ]);
});

test("returns null if input does not start with <|im_start|>", () => {
    fc.assert(
        fc.property(anythingNotToken, (input) => {
            const result = parseChatML(input);
            expect(result).toBeNull();
        }),
    );
});

test("parses ChatML", () => {
    fc.assert(
        fc.property(
            anyRole,
            anyRole,
            anythingNotToken,
            fc.constantFrom("<|im_sep|>", "\n", " "),
            (role1, role2, content, sep) => {
                const input = `<|im_start|>${role1}${sep}${content}<|im_end|><|im_start|>${role2}${sep}${content}<|im_end|>`;
                const result = parseChatML(input);

                expect(result).toHaveLength(2);
                // Trimming before the ending token is removed preserves whitespace just before it.
                expect(result).toEqual([
                    {
                        role: role1,
                        content: content.trimStart(),
                        thoughts: [],
                    },
                    {
                        role: role2,
                        content: content.trimStart(),
                        thoughts: [],
                    },
                ]);
            },
        ),
    );
});

test("parses messages without an ending token and requires a separator after each role", () => {
    // The final bare role is content. Only the first role has a newline separator.
    expect(parseChatML("<|im_start|>assistant\n<|im_start|>assistant")).toEqual([
        { role: "assistant", content: "", thoughts: [] },
        { role: "user", content: "assistant", thoughts: [] },
    ]);

    fc.assert(
        fc.property(
            anyRole,
            anyRole,
            // Keep the final separator when the parser trims the entire input.
            anythingNotToken.filter((text) => text.trim().length > 0),
            fc.constantFrom("<|im_sep|>", "\n", " "),
            (role1, role2, content, sep) => {
                const input = `<|im_start|>${role1}${sep}${content}<|im_start|>${role2}${sep}${content}`;
                expect(parseChatML(input)).toEqual([
                    { role: role1, content: content.trim(), thoughts: [] },
                    { role: role2, content: content.trim(), thoughts: [] },
                ]);
            },
        ),
    );
});

test("extracts thoughts", () => {
    // An empty block stays in the content on both hosts.
    expect(parseChatML("<|im_start|>assistant<|im_sep|><Thoughts></Thoughts> OK")).toEqual([
        {
            role: "assistant",
            content: "<Thoughts></Thoughts> OK",
            thoughts: [],
        },
    ]);

    fc.assert(
        fc.property(
            anythingNotToken.filter((s) => s.length > 0),
            anythingNotToken,
            (thoughts, content) => {
                const input = `<|im_start|>assistant<|im_sep|><Thoughts>${thoughts}</Thoughts>${content}<|im_end|>`;
                const result = parseChatML(input);

                expect(result).toHaveLength(1);
                expect(result?.[0]).toEqual({
                    role: "assistant",
                    content,
                    thoughts: [thoughts],
                });
            },
        ),
        { seed: 409853665, path: "6:0", endOnFailure: true },
    );
});

test("captures each thought block on its own and keeps the text between them", () => {
    const input = `<|im_start|>assistant<|im_sep|>Start <Thoughts>Thought 1</Thoughts> Middle <Thoughts>Thought 2</Thoughts> End<|im_end|>`;
    expect(parseChatML(input)).toEqual([
        { role: "assistant", content: "Start  Middle  End", thoughts: ["Thought 1", "Thought 2"] },
    ]);
});

test("defaults to user role if unknown prefix", () => {
    fc.assert(
        fc.property(
            fc.string().filter((s) => s.trim().length > 0 && s !== "assistant" && s !== "system" && s !== "user"),
            fc.string(),
            // No simple whitespace (ambiguous)
            fc.constantFrom("<|im_sep|>", "\n"),
            (prefix, content, sep) => {
                const input = `<|im_start|>${prefix}${sep}${content}<|im_end|>`;
                const result = parseChatML(input);

                expect(result).toHaveLength(1);
                expect(result?.[0]).toEqual({
                    role: "user",
                    // An unknown role stays in the message, including its separator.
                    content: `${prefix}${sep}${content}`.trimStart(),
                    thoughts: [],
                });
            },
        ),
    );
});

test("handles empty segments", () => {
    const input = `<|im_start|><|im_start|><|im_start|>user<|im_sep|><|im_sep|>Content<|im_sep|><|im_end|><|im_end|><|im_end|>`;
    const result = parseChatML(input);

    expect(result).toHaveLength(1);
    expect(result).toEqual([
        {
            role: "user",
            content: "<|im_sep|>Content<|im_sep|><|im_end|><|im_end|>",
            thoughts: [],
        },
    ]);
});
