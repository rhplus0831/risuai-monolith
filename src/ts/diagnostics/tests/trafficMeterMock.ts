import { vi } from "vitest";

type TrafficMeterModule = typeof import("../trafficMeter");

/**
 * Every export of `src/ts/diagnostics/trafficMeter.ts` as a mock, for `vi.mock`: a meter that is off,
 * counts nothing, and stores nothing. The defaults `satisfies` the module's type, so a new or reshaped
 * export fails `pnpm check` here.
 *
 * Load it inside the hoisted factory, and pass a file's own handles as `overrides`:
 *
 * ```ts
 * vi.mock("../diagnostics/trafficMeter", async () =>
 *     (await import("../diagnostics/tests/trafficMeterMock")).createTrafficMeterMock({ meterSocketFrame: mocks.frame }),
 * );
 * ```
 */
export function createTrafficMeterMock(overrides: Partial<TrafficMeterModule> = {}): TrafficMeterModule {
    const empty = () => ({ down: 0, up: 0, requests: 0, cached: 0 });
    const defaults = {
        TRAFFIC_METER_ENABLED_KEY: "risu-traffic-meter-enabled",
        TRAFFIC_MESSAGE: "risu-traffic",
        EXTERNAL_ROUTE: "external",
        KEEP_DAYS: 90,
        TRAFFIC_GROUPS: ["data", "chat", "resources", "other"],
        trafficKey: vi.fn<TrafficMeterModule["trafficKey"]>(
            (channel, route, detail = "") => `${channel}|${route}|${detail}`,
        ),
        trafficKeyParts: vi.fn<TrafficMeterModule["trafficKeyParts"]>(() => ({ channel: "", route: "", detail: "" })),
        trafficGroup: vi.fn<TrafficMeterModule["trafficGroup"]>(() => "other"),
        noteBatchSplit: vi.fn<TrafficMeterModule["noteBatchSplit"]>(),
        meterFetch: vi.fn<TrafficMeterModule["meterFetch"]>(),
        meterSocketFrame: vi.fn<TrafficMeterModule["meterSocketFrame"]>(),
        meterFeedFrame: vi.fn<TrafficMeterModule["meterFeedFrame"]>(),
        startTrafficMeter: vi.fn<TrafficMeterModule["startTrafficMeter"]>(),
        isTrafficMeterEnabled: vi.fn<TrafficMeterModule["isTrafficMeterEnabled"]>(() => false),
        setTrafficMeterEnabled: vi.fn<TrafficMeterModule["setTrafficMeterEnabled"]>(),
        trafficDay: vi.fn<TrafficMeterModule["trafficDay"]>(() => "2026-01-01"),
        flushTraffic: vi.fn<TrafficMeterModule["flushTraffic"]>(async () => {}),
        readTraffic: vi.fn<TrafficMeterModule["readTraffic"]>(async () => []),
        clearTraffic: vi.fn<TrafficMeterModule["clearTraffic"]>(async () => {}),
        summarizeTraffic: vi.fn<TrafficMeterModule["summarizeTraffic"]>(() => ({
            rows: [],
            groups: { data: empty(), chat: empty(), resources: empty(), other: empty() },
            total: empty(),
        })),
        formatTraffic: vi.fn<TrafficMeterModule["formatTraffic"]>(() => ""),
    } satisfies TrafficMeterModule;
    return { ...defaults, ...overrides };
}
