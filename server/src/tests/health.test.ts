// @vitest-environment node
import { writeFileSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import * as resourceStore from "../data/resourceStore.ts";
import { createTestServer } from "./testSupport.ts";

it("serves a minimal, uncached health response without credentials, including HEAD", async ({ onTestFinished }) => {
    const server = createTestServer({ password: "pw" });
    onTestFinished(server.close);
    writeFileSync(
        path.join(server.rootDir, "dist", "build-info.json"),
        JSON.stringify({ commit: "123456789abcdef", date: "2030-01-01", dirty: false }),
    );

    const get = await server.app.request("/health");
    expect(get.status).toBe(200);
    expect(get.headers.get("cache-control")).toBe("no-store");
    expect(await get.json()).toEqual({ status: "ok" });

    const head = await server.app.request("/health", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("cache-control")).toBe("no-store");
    expect(await head.text()).toBe("");
});

it("reports shutdown with a retry hint", async ({ onTestFinished }) => {
    const server = createTestServer({ password: "pw" });
    onTestFinished(server.close);
    server.context.beginShutdown();

    const response = await server.app.request("/health");
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "shutting_down" });
});

it("reports unavailable when the resource store is closed", async ({ onTestFinished }) => {
    const open = vi.spyOn(resourceStore, "createResourceStore");
    onTestFinished(() => open.mockRestore());
    const server = createTestServer({ password: "pw" });
    onTestFinished(server.close);
    const store = open.mock.results[0].value as resourceStore.ResourceStore;
    open.mockRestore();
    store.close();

    const response = await server.app.request("/health");
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "unavailable" });
});
