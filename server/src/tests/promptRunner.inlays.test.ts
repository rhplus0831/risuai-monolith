// @vitest-environment node
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { expect, it, onTestFinished, vi, type MockInstance } from "vitest";
import { createInlayImageCache } from "../prompt/inlayImages.ts";
import { TransformersQueueFullError } from "../prompt/transformers.ts";
import {
    batch,
    patchPreset,
    profileId,
    rootDir,
    runPromptJob,
    seedCharacter,
    single,
    transformers,
} from "./promptRunnerHarness.ts";

it("reuses unchanged image inlays between jobs and retries captions after a failure or file replacement", async () => {
    const profile = (await single("modelProfiles")).data.find((item: any) => item.id === profileId);
    onTestFinished(() => patchPreset("modelProfiles", profileId, profile));
    const file = path.join(rootDir, "save", "assets", "kite.png");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "red");
    const data = { name: "kite", ext: "png", type: "image", asset: "assets/kite.png", width: 32, height: 32 };
    expect((await batch({ ops: [{ kind: "inlays", id: "kite", baseRevision: null, data }] })).status).toBe(200);
    const chaId = await seedCharacter({
        name: "Ann",
        messages: [{ role: "user", chatId: "photo", data: "See {{inlay::kite}}" }],
    });
    const preview = () => runPromptJob("preview", chaId);
    const image = (color: string) => "data:image/png;base64," + Buffer.from(color).toString("base64");
    const caption = vi
        .spyOn(transformers, "runImageCaption")
        .mockImplementation(async (url) => (url === image("red") ? "Red kite" : "Tan kite"));
    onTestFinished(() => caption.mockRestore());
    const readCount = countReads(file);
    const check = async (message: object) => {
        expect(await preview()).toMatchObject({
            type: "done",
            result: { messages: expect.arrayContaining([expect.objectContaining({ memo: "photo", ...message })]) },
        });
    };

    await patchPreset("modelProfiles", profileId, { modelId: "gpt35" });
    for (let i = 0; i < 3; i++) await check({ content: "See [Red kite]" });
    expect.soft(readCount()).toBe(1);
    expect.soft(caption).toHaveBeenCalledTimes(1);

    await patchPreset("modelProfiles", profileId, { modelId: "gpt4o" });
    const before = readCount();
    for (let i = 0; i < 3; i++) {
        await check({ multimodals: [{ type: "image", base64: image("red"), width: 32, height: 32 }] });
    }
    expect.soft(readCount() - before).toBe(1);

    await fs.writeFile(file + ".tmp", "tan");
    await fs.rename(file + ".tmp", file);
    await check({ multimodals: [{ type: "image", base64: image("tan"), width: 32, height: 32 }] });
    await patchPreset("modelProfiles", profileId, { modelId: "gpt35" });
    caption.mockRejectedValueOnce(new TransformersQueueFullError());
    expect(await preview()).toMatchObject({ type: "error", status: 429 });
    await check({ content: "See [Tan kite]" });
    expect.soft(caption).toHaveBeenCalledTimes(3);
    await fs.unlink(file);
    await check({ content: expect.stringMatching(/^See\s*$/) });
});

it("reuses unchanged asset prompt images and refreshes replaced files", async () => {
    const file = path.join(rootDir, "save", "assets", "flag.png");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "red");
    const chaId = await seedCharacter({
        name: "Ann",
        extra: { additionalAssets: [["flag", "assets/flag.png", "png"]] },
        messages: [{ role: "user", chatId: "photo", data: "See {{asset_prompt::flag}}" }],
    });
    const readCount = countReads(file);
    const check = async (color: string) => {
        const base64 = "data:image/png;base64," + Buffer.from(color).toString("base64");
        expect(await runPromptJob("preview", chaId)).toMatchObject({
            type: "done",
            result: {
                messages: expect.arrayContaining([
                    expect.objectContaining({ memo: "photo", multimodals: [{ type: "image", base64 }] }),
                ]),
            },
        });
    };
    for (let i = 0; i < 3; i++) await check("red");
    expect.soft(readCount()).toBe(1);
    await fs.writeFile(file + ".tmp", "tan");
    await fs.rename(file + ".tmp", file);
    await check("tan");
    expect(readCount()).toBe(2);
});

function countReads(file: string) {
    const reads: MockInstance<FileHandle["readFile"]>[] = [];
    const open = fs.open;
    const spy = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
        const handle = await open(...args);
        if (args[0] === file) reads.push(vi.spyOn(handle, "readFile"));
        return handle;
    });
    onTestFinished(() => spy.mockRestore());
    return () => reads.reduce((total, read) => total + read.mock.calls.length, 0);
}

it("keeps cleared and oversized captions out of later prompts and distinguishes MIME types", async () => {
    const savePath = path.join(rootDir, "save");
    await fs.mkdir(path.join(savePath, "assets"), { recursive: true });
    await fs.writeFile(path.join(savePath, "assets", "drawing"), "sample");
    const cache = createInlayImageCache(savePath);
    const large = "x".repeat(4096);
    const caption = vi
        .fn(async () => "")
        .mockImplementationOnce(async () => {
            cache.clear();
            return "previous";
        })
        .mockResolvedValueOnce(large);
    const read = (mime = "image/png") => cache.read("assets/drawing", mime, caption);
    expect((await read())?.data).toBe("previous");
    expect((await read())?.data).toBe(large);
    expect((await read())?.data).toBe("");
    expect((await read())?.data).toBe("");
    expect(caption).toHaveBeenCalledTimes(3);
    await read("image/jpeg");
    expect(caption).toHaveBeenCalledTimes(4);
});
