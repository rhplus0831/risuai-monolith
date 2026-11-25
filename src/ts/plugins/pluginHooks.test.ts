import { afterEach, describe, expect, it } from "vitest";
import {
    createPluginHookSets,
    dropJobHookBindings,
    type EditFunction,
    jobHooks,
    pluginHooks,
    recordHookOwner,
    setJobHookBindings,
} from "./pluginHooks";

type EditKind = "editinput" | "editoutput";

function register(kind: EditKind, owner: object, hook: EditFunction) {
    recordHookOwner(hook, owner);
    pluginHooks[kind].add(hook);
}

async function walk(kind: EditKind, jobId?: string) {
    const seen: string[] = [];
    for (const hook of jobHooks(kind, jobId)) seen.push(await hook(""));
    return seen;
}

afterEach(() => {
    dropJobHookBindings("job");
    pluginHooks.editinput.clear();
    pluginHooks.editoutput.clear();
});

describe("jobHooks", () => {
    it("substitutes only at the bound owner's first entry and leaves unbound walks in registration order", async () => {
        const owner = {};
        register("editoutput", {}, () => "unbound owner");
        register("editoutput", owner, () => "main first");
        pluginHooks.editoutput.add(() => "plain");
        register("editoutput", owner, () => "main second");

        const bound = createPluginHookSets();
        bound.editoutput.add(() => "bound first").add(() => "bound second");
        const otherOwner = {};
        const other = createPluginHookSets();
        other.editoutput.add(() => "other instance");
        setJobHookBindings(
            "job",
            new Map([
                [otherOwner, { hooks: other, alive: () => true }],
                [owner, { hooks: bound, alive: () => true }],
            ]),
        );

        const boundOrder = ["unbound owner", "bound first", "bound second", "plain"];
        expect(await walk("editoutput", "job")).toEqual(boundOrder);
        register("editoutput", otherOwner, () => "other main");
        expect(await walk("editoutput", "job")).toEqual([...boundOrder, "other instance"]);

        const main = ["unbound owner", "main first", "plain", "main second", "other main"];
        expect(await walk("editoutput", "unbound job")).toEqual(main);
        expect(await walk("editoutput")).toEqual(main);
    });

    it("keeps the main entries for the whole walk when the bound kind is empty or the instance is disposed", async () => {
        const owner = {};
        const bound = createPluginHookSets();
        bound.editoutput.add(() => "bound output");
        let alive = true;
        setJobHookBindings("job", new Map([[owner, { hooks: bound, alive: () => alive }]]));
        register("editinput", owner, () => {
            bound.editinput.add(() => "late bound input");
            return "main first";
        });
        register("editinput", owner, () => "main second");
        register("editoutput", owner, () => "main output");

        expect(await walk("editinput", "job")).toEqual(["main first", "main second"]);
        alive = false;
        expect(await walk("editoutput", "job")).toEqual(["main output"]);
    });

    it("visits additions and skips removals in both sets while a bound hook is awaited", async () => {
        const owner = {};
        const bound = createPluginHookSets();
        let resume!: (text: string) => void;
        const held = new Promise<string>((resolve) => {
            resume = resolve;
        });
        const removedBound = () => "removed bound";
        const removedMain = () => "removed main";
        bound.editoutput.add(() => held).add(removedBound);
        register("editoutput", owner, () => "main");
        pluginHooks.editoutput.add(removedMain);
        setJobHookBindings("job", new Map([[owner, { hooks: bound, alive: () => true }]]));

        const walking = walk("editoutput", "job");
        bound.editoutput.delete(removedBound);
        bound.editoutput.add(() => "added bound");
        pluginHooks.editoutput.delete(removedMain);
        pluginHooks.editoutput.add(() => "added main");
        resume("held bound");

        expect(await walking).toEqual(["held bound", "added bound", "added main"]);
    });
});
