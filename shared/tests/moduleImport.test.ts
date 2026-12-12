// @vitest-environment node
import { expect, it, vi } from "vitest";
import { decodeModuleMain, ModuleFileError } from "../moduleImport.ts";
import { encodeRPack } from "../rpack.ts";

vi.mock("../charxImport.ts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../charxImport.ts")>()),
    MAX_CHARX_ENTRIES: 2,
}));

const pack = (json: string) => encodeRPack(new TextEncoder().encode(json));

it("rejects excess asset rows before JSON.parse, even with an escaped key and no asset payloads", () => {
    const json = String.raw`{"module":{"\u0061ssets":[ [], [], [] ]},"type":"risuModule"}`;
    const bytes = pack(json);
    const parse = vi.spyOn(JSON, "parse");
    try {
        expect(() => decodeModuleMain(bytes)).toThrow(ModuleFileError);
        expect(parse).not.toHaveBeenCalledWith(json);
    } finally {
        parse.mockRestore();
    }
});

it("counts whole entries separately in each list and ignores punctuation within strings and rows", () => {
    const module = {
        name: '[],{},\\",,',
        assets: [["a,]}{", "", "ext", "extra"], []],
        lorebook: [{ content: '[,],",,,,' }, { content: "\\\\" }],
    };
    expect(decodeModuleMain(pack(JSON.stringify({ module, type: "risuModule" })))).toEqual(module);
});
