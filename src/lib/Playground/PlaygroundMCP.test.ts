// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Mcp = typeof import("src/ts/process/mcp/mcp");
const mcp = vi.hoisted(() => ({
    initializeMCPs: vi.fn<Mcp["initializeMCPs"]>(),
    getMCPMeta: vi.fn<Mcp["getMCPMeta"]>(),
    getMCPTools: vi.fn<Mcp["getMCPTools"]>(),
    callMCPTool: vi.fn<Mcp["callMCPTool"]>(),
}));
vi.mock("src/ts/process/mcp/mcp", () => mcp satisfies Partial<Mcp>);
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { alertError } from "src/ts/alert";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import PlaygroundMCP from "./PlaygroundMCP.svelte";

let target: HTMLDivElement;
let instance: ReturnType<typeof mount>;

const tool = (name: string) => ({ name, description: "", inputSchema: {}, mcpURL: "https://mcp.example" });
const meta = (name: string): Awaited<ReturnType<Mcp["getMCPMeta"]>> => ({
    server: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name, version: "1" } },
});

/** Drains the mocked calls' promises and Svelte's effects. */
async function settle() {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    flushSync();
}
function button(label: string) {
    return [...target.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
}
async function refresh() {
    button("Refresh").click();
    await settle();
}
async function execute(input?: string) {
    if (input !== undefined) {
        const field = target.querySelector<HTMLTextAreaElement>('textarea[placeholder="Input for this tool"]')!;
        field.value = input;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    }
    button("Execute forecast").click();
    await settle();
}

beforeEach(() => {
    installFlatDatabase({ characters: [] });
    vi.mocked(alertError).mockReset();
    for (const mock of Object.values(mcp)) mock.mockReset();
    mcp.initializeMCPs.mockResolvedValue(undefined);
    mcp.getMCPMeta.mockResolvedValue(meta("Weather"));
    mcp.getMCPTools.mockResolvedValue([tool("forecast")]);
    mcp.callMCPTool.mockResolvedValue([]);
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(PlaygroundMCP, { target });
    flushSync();
});

afterEach(async () => {
    await unmount(instance);
    target.remove();
});

it.each([
    { state: "untouched", input: undefined },
    { state: "blank", input: " \n " },
])("calls a tool with an empty object when its input is $state", async ({ input }) => {
    await refresh();
    await execute(input);
    expect(mcp.callMCPTool).toHaveBeenCalledExactlyOnceWith("forecast", {});
    expect(alertError).not.toHaveBeenCalled();
});

it("shows malformed JSON as an error without calling the tool", async () => {
    await refresh();
    await execute('{"city":');
    expect(alertError).toHaveBeenCalledExactlyOnceWith(expect.any(SyntaxError));
    expect(mcp.callMCPTool).not.toHaveBeenCalled();
});

it("shows the error of a rejected tool call", async () => {
    const error = new Error("The station is offline");
    mcp.callMCPTool.mockRejectedValueOnce(error);
    await refresh();
    await execute('{"city":"Lyon"}');
    expect(mcp.callMCPTool).toHaveBeenCalledExactlyOnceWith("forecast", { city: "Lyon" });
    expect(alertError).toHaveBeenCalledExactlyOnceWith(error);
});

it("runs one refresh at a time", async () => {
    let finish!: () => void;
    mcp.initializeMCPs.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    button("Refresh").click();
    button("Refresh").click();
    await settle();
    button("Refresh").click();
    expect(mcp.initializeMCPs).toHaveBeenCalledOnce();

    finish();
    await settle();
    expect(button("Execute forecast")).toBeDefined();
    await refresh();
    expect(mcp.initializeMCPs).toHaveBeenCalledTimes(2);
});

it("keeps the shown servers and tools when a refresh fails, and refreshes again afterwards", async () => {
    const metadata = () => target.querySelector("textarea")!.value;
    await refresh();
    expect(metadata()).toContain("Weather");

    const error = new Error("The server closed the connection");
    mcp.getMCPMeta.mockResolvedValue(meta("Tides"));
    mcp.getMCPTools.mockRejectedValueOnce(error);
    await refresh();
    expect(alertError).toHaveBeenCalledExactlyOnceWith(error);
    expect(metadata()).toContain("Weather");
    expect(metadata()).not.toContain("Tides");
    expect(button("Execute forecast")).toBeDefined();

    mcp.getMCPTools.mockResolvedValueOnce([tool("high-tide")]);
    await refresh();
    expect(metadata()).toContain("Tides");
    expect(button("Execute high-tide")).toBeDefined();
    expect(button("Execute forecast")).toBeUndefined();
});
