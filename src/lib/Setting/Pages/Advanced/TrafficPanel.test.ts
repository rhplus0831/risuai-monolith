// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The traffic panel: the switch shows and sets the meter's state; the stored rows are read on open, by
// Refresh, and after each action, and added up for the chosen period by group and by route; Download
// writes every stored row as CSV (or says nothing was counted); Clear deletes them; a failed read or
// clear shows a fixed notice. The meter's pure helpers (summary, keys, days, CSV) are the real ones.

type Row = import("src/ts/diagnostics/trafficMeter").TrafficRow;

const deps = vi.hoisted(() => ({
    enabled: false,
    setTrafficMeterEnabled: vi.fn<(on: boolean) => void>(),
    readTraffic: vi.fn<() => Promise<unknown[]>>(),
    clearTraffic: vi.fn<() => Promise<void>>(),
    downloadFile: vi.fn<(name: string, data: string) => Promise<void>>(),
}));
vi.mock("src/ts/diagnostics/trafficMeter", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/diagnostics/trafficMeter")>()),
    isTrafficMeterEnabled: () => deps.enabled,
    setTrafficMeterEnabled: (on: boolean) => {
        deps.setTrafficMeterEnabled(on);
        deps.enabled = on;
    },
    readTraffic: () => deps.readTraffic(),
    clearTraffic: () => deps.clearTraffic(),
}));
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({
        downloadFile: (name: string, data: string) => deps.downloadFile(name, data),
    }),
);

import { language } from "src/lang";
import { deferred } from "src/ts/storage/tests/fakeResourceServer";
import TrafficPanel from "./TrafficPanel.svelte";

const settle = async () => {
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
};

const row = (day: string, key: string, down: number, up = 0, requests = 1, cached = 0): Row => ({
    day,
    key,
    down,
    up,
    requests,
    cached,
});
/** Today is 2026-11-28: one row of today, one of four days ago, one of a month ago. */
const ROWS = [
    row("2026-11-28", "http|/api/asset/*|thumb", 3 * 1024, 0, 6, 4),
    row("2026-11-28", "job|chunk|", 1024, 0, 40),
    row("2026-11-24", "http|/api/resources/batch|chats", 0, 4 * 1024, 0),
    row("2026-10-20", "feed|change|records", 8 * 1024 * 1024),
];

let target: HTMLElement;
const mounted: object[] = [];
beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 28, 12));
    deps.enabled = false;
    for (const mock of [deps.setTrafficMeterEnabled, deps.readTraffic, deps.clearTraffic, deps.downloadFile]) {
        mock.mockReset();
    }
    deps.readTraffic.mockResolvedValue(ROWS);
    deps.clearTraffic.mockResolvedValue();
    deps.downloadFile.mockResolvedValue();
    target = document.createElement("div");
    document.body.appendChild(target);
});
afterEach(async () => {
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
    target.remove();
    vi.useRealTimers();
});

async function open() {
    mounted.push(mount(TrafficPanel, { target }));
    await settle();
    const button = (label: string) =>
        [...target.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
    const cells = (element: Element) => [...element.querySelectorAll("td")].map((cell) => cell.textContent?.trim());
    return {
        checkbox: () => target.querySelector<HTMLInputElement>("input[type=checkbox]")!,
        button,
        text: () => target.textContent ?? "",
        total: () => target.querySelector("[data-traffic-total]")?.textContent?.trim(),
        group: (name: string) =>
            target.querySelector(`[data-traffic-group="${name}"]`)?.textContent?.replace(/\s+/g, " ").trim(),
        rows: () => [...target.querySelectorAll("[data-traffic-row]")].map(cells),
    };
}

describe("TrafficPanel", () => {
    it("shows the switch's state and today's totals by group and by route, largest first", async () => {
        deps.enabled = true;
        const view = await open();
        expect(view.checkbox().checked).toBe(true);
        expect(view.total()).toBe(language.trafficTotal.replace("{{down}}", "4.0 KiB").replace("{{up}}", "0 B"));
        expect(view.group("resources")).toBe(`${language.trafficGroupResources} ↓ 3.0 KiB · ↑ 0 B · 75%`);
        expect(view.group("chat")).toBe(`${language.trafficGroupChat} ↓ 1.0 KiB · ↑ 0 B · 25%`);
        expect(view.group("data")).toBe(`${language.trafficGroupData} ↓ 0 B · ↑ 0 B · 0%`);
        expect(view.rows()).toEqual([
            ["/api/asset/* (thumb)", language.trafficGroupResources, "3.0 KiB", "0 B", "6", "4"],
            [`${language.trafficChannelJob}: chunk`, language.trafficGroupChat, "1.0 KiB", "0 B", "40", "0"],
        ]);
    });

    it("adds up the last seven days or every stored day when the period changes", async () => {
        const view = await open();
        view.button(language.trafficPeriodWeek).click();
        await settle();
        expect(view.rows().map((cells) => cells[0])).toEqual([
            "/api/resources/batch (chats)",
            "/api/asset/* (thumb)",
            `${language.trafficChannelJob}: chunk`,
        ]);
        expect(view.group("chat")).toBe(`${language.trafficGroupChat} ↓ 1.0 KiB · ↑ 4.0 KiB · 63%`);
        view.button(language.trafficPeriodAll).click();
        await settle();
        expect(view.rows()[0]).toEqual([
            `${language.trafficChannelFeed}: change (records)`,
            language.trafficGroupData,
            "8.0 MiB",
            "0 B",
            "1",
            "0",
        ]);
        expect(view.rows()).toHaveLength(4);
    });

    it("says nothing was counted in a period without rows", async () => {
        deps.readTraffic.mockResolvedValue([ROWS[3]]);
        const view = await open();
        expect(view.text()).toContain(language.trafficEmpty);
        expect(view.rows()).toEqual([]);
    });

    it("turns the meter on from the switch and rereads the rows", async () => {
        const view = await open();
        expect(view.checkbox().checked).toBe(false);
        expect(deps.readTraffic).toHaveBeenCalledTimes(1);
        view.checkbox().click();
        await settle();
        expect(deps.setTrafficMeterEnabled).toHaveBeenCalledExactlyOnceWith(true);
        expect(view.checkbox().checked).toBe(true);
        expect(deps.readTraffic).toHaveBeenCalledTimes(2);
    });

    it("rereads the rows on Refresh", async () => {
        const view = await open();
        deps.readTraffic.mockResolvedValue([row("2026-11-28", "http|/proxy2|", 2048, 1024)]);
        view.button(language.trafficRefresh).click();
        await settle();
        expect(view.rows()).toEqual([["/proxy2", language.trafficGroupOther, "2.0 KiB", "1.0 KiB", "1", "0"]]);
    });

    it("downloads every stored row as CSV, whatever the period shown", async () => {
        const view = await open();
        view.button(language.trafficDownload).click();
        await settle();
        expect(deps.downloadFile).toHaveBeenCalledOnce();
        const [name, data] = deps.downloadFile.mock.calls[0];
        expect(name).toMatch(/^metatron-traffic-\d{8}T\d+Z\.csv$/);
        expect(data.trim().split("\n")).toHaveLength(1 + ROWS.length);
        expect(data).toContain("2026-10-20,data,feed,change,records,8388608,0,1,0");
    });

    it("says nothing was counted instead of downloading nothing", async () => {
        deps.readTraffic.mockResolvedValue([]);
        const view = await open();
        view.button(language.trafficDownload).click();
        await settle();
        expect(deps.downloadFile).not.toHaveBeenCalled();
        expect(view.text()).toContain(language.trafficEmpty);
    });

    it("clears the counts and shows the emptied store", async () => {
        const view = await open();
        deps.readTraffic.mockResolvedValue([]);
        view.button(language.trafficClear).click();
        await settle();
        expect(deps.clearTraffic).toHaveBeenCalledOnce();
        expect(view.rows()).toEqual([]);
        expect(view.text()).toContain(language.trafficEmpty);
    });

    it.each(["while the clear runs", "after the clear"])(
        "keeps rows read before Clear off the panel when that read settles %s",
        async (moment) => {
            const slowRead = deferred<unknown[]>();
            const clearing = deferred();
            deps.readTraffic.mockReturnValueOnce(slowRead.promise).mockResolvedValue([]);
            deps.clearTraffic.mockReturnValueOnce(clearing.promise);
            const view = await open();
            view.button(language.trafficClear).click();
            await settle();
            if (moment === "while the clear runs") {
                slowRead.resolve(ROWS);
                await settle();
                expect(view.rows()).toEqual([]);
            }
            clearing.resolve();
            await settle();
            slowRead.resolve(ROWS);
            await settle();
            expect(view.rows()).toEqual([]);
            expect(view.text()).toContain(language.trafficEmpty);
        },
    );

    it.each([
        { outcome: "returns older rows", settleSlowRead: () => ROWS },
        { outcome: "fails", settleSlowRead: () => Promise.reject<unknown[]>(new Error("SecurityError")) },
    ])("keeps a newer refresh's rows when an earlier read $outcome late", async ({ settleSlowRead }) => {
        const slowRead = deferred<unknown[]>();
        deps.readTraffic
            .mockReturnValueOnce(slowRead.promise)
            .mockResolvedValue([row("2026-11-28", "http|/proxy2|", 2048, 1024)]);
        const view = await open();
        view.button(language.trafficRefresh).click();
        await settle();
        const newerRows = [["/proxy2", language.trafficGroupOther, "2.0 KiB", "1.0 KiB", "1", "0"]];
        expect(view.rows()).toEqual(newerRows);

        slowRead.resolve(settleSlowRead());
        await settle();
        expect(view.rows()).toEqual(newerRows);
        expect(view.text()).not.toContain(language.trafficUnavailable);
    });

    it("says the counts cannot be read, not that nothing was counted, when the store fails", async () => {
        deps.readTraffic.mockRejectedValue(new Error("SecurityError"));
        const view = await open();
        expect(view.text()).toContain(language.trafficUnavailable);
        expect(view.text()).not.toContain(language.trafficEmpty);
        view.button(language.trafficDownload).click();
        await settle();
        expect(deps.downloadFile).not.toHaveBeenCalled();
        expect(view.text()).toContain(language.trafficFailed);
    });

    it("shows a notice when clearing fails", async () => {
        deps.clearTraffic.mockRejectedValue(new Error("blocked"));
        const view = await open();
        view.button(language.trafficClear).click();
        await settle();
        expect(view.text()).toContain(language.trafficFailed);
        expect(view.rows()).toHaveLength(2);
    });
});
