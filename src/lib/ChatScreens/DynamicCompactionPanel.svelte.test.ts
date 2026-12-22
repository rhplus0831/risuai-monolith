import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    DYNAMIC_COMPACTION_PATH,
    type DynamicCompactionPreview,
    type DynamicSectionUsage,
} from "../../../shared/dynamicCompaction.ts";
import { changeLanguage, language } from "src/lang";
import DynamicCompactionPanel from "./DynamicCompactionPanel.svelte";

const mocks = vi.hoisted(() => ({
    authFetch: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
    alertError: vi.fn(),
}));

vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: (path, init) => mocks.authFetch(path, init),
    }),
);
vi.mock("src/ts/storage/resourceClient", async () =>
    (await import("src/ts/storage/tests/resourceClientMock")).createResourceClientMock({
        getResourceEpoch: vi.fn(() => "e1"),
    }),
);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({ alertError: mocks.alertError }),
);

// The meter's “Compact Dynamic Content” against a fake server: the preview and its cancellation send nothing
// that changes state, a confirmation carries the preview's stamp, and a refusal shows the server's reason.

const ref = { chaId: "c", chatId: "k" };
const usage = (patches: number, base: number, patch: number, stale = 0): DynamicSectionUsage => ({
    patches,
    itemChanges: patches > 0 ? 1 : 0,
    baseTokens: base,
    patchTokens: patch,
    staleTokens: stale,
});
const COMMITTED_AT = Date.UTC(2026, 11, 23, 9, 0);

function held(fields: Partial<Extract<DynamicCompactionPreview, { held: true }>> = {}) {
    return {
        held: true as const,
        busy: false,
        stamp: "3:r1",
        committedAt: COMMITTED_AT,
        estimate: {
            sent: usage(4, 500, 300, 120),
            compacted: usage(0, 520, 0),
            offLoreTokens: 40,
            cacheTtlMs: 300_000,
        },
        scheduled: false,
        ...fields,
    };
}

type Call = { method: string; path: string; body?: unknown };
let calls: Call[];
let target: HTMLElement;
let mounted: ReturnType<typeof mount> | undefined;

/** Answers each route from `routes`, recording the calls. */
function serve(routes: { get?: () => Response; post?: (body: any) => Response; del?: () => Response }) {
    mocks.authFetch.mockImplementation(async (path, init) => {
        const method = init?.method ?? "GET";
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        calls.push({ method, path, ...(body ? { body } : {}) });
        const answer = method === "GET" ? routes.get?.() : method === "POST" ? routes.post?.(body) : routes.del?.();
        return answer ?? Response.json({ error: "Not found" }, { status: 404 });
    });
}

async function settle() {
    for (let i = 0; i < 10; i++) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
}

async function show(props: { generating?: boolean } = {}) {
    mounted = mount(DynamicCompactionPanel, { target, props: { chatRef: ref, ...props } });
    await settle();
}

const q = (selector: string) => target.querySelector<HTMLElement>(selector);
const button = (name: string) => q(`[data-dynamic-compaction-${name}]`) as HTMLButtonElement;
const row = (name: string) => q(`[data-dynamic-compaction-row="${name}"]`)?.textContent?.trim();
async function click(name: string) {
    button(name).click();
    await settle();
}
const changing = () => calls.filter(({ method }) => method !== "GET");

beforeEach(async () => {
    await changeLanguage("en");
    calls = [];
    mocks.alertError.mockReset();
    target = document.createElement("div");
    document.body.append(target);
});
afterEach(() => {
    if (mounted) unmount(mounted);
    mounted = undefined;
    target.remove();
});

describe("DynamicCompactionPanel", () => {
    it("previews the space a compaction frees and cancels without changing anything", async () => {
        serve({ get: () => Response.json(held()) });
        await show();
        expect(calls).toEqual([{ method: "GET", path: `${DYNAMIC_COMPACTION_PATH}/c/k` }]);
        await click("open");
        const s = language.dynamicSectionCompaction;
        const tokens = language.contextUsage.tokens;
        expect(row("current")).toBe(tokens("800"));
        expect(row("patches")).toBe("4");
        expect(row("stale")).toBe(tokens("120"));
        expect(row("offLore")).toBe(tokens("40"));
        expect(row("after")).toBe(s.estimate(tokens("520")));
        // The whole patch would not be saved: the new snapshot is larger than the old one.
        expect(row("freed")).toBe(s.estimate(tokens("280")));
        expect(target.textContent).toContain(s.cacheNote);
        await click("close");
        expect(q("[data-dynamic-compaction-preview]")).toBeNull();
        expect(changing()).toEqual([]);
    });

    it("compacts now with the preview's stamp once, however often it is clicked, and shows the result", async () => {
        let answer: (response: Response) => void = () => {};
        let current: DynamicCompactionPreview = held();
        // The confirmation's answer waits, so the second click comes while it is in flight.
        mocks.authFetch.mockImplementation(async (path, init) => {
            const method = init?.method ?? "GET";
            calls.push({ method, path, ...(init?.body ? { body: JSON.parse(init.body as string) } : {}) });
            return method === "GET" ? Response.json(current) : new Promise<Response>((resolve) => (answer = resolve));
        });
        await show();
        await click("open");
        button("now").click();
        button("now").click();
        await settle();
        expect(button("now").disabled).toBe(true);
        expect(changing()).toEqual([
            {
                method: "POST",
                path: DYNAMIC_COMPACTION_PATH,
                body: { characterId: "c", chatId: "k", stamp: "3:r1", when: "now" },
            },
        ]);
        const manual = { before: usage(4, 500, 300, 120), after: usage(0, 520, 0), at: COMMITTED_AT + 60_000 };
        current = held({ stamp: "4:r1", manual });
        answer(Response.json({ outcome: "compacted", preview: current }));
        await settle();
        expect(q("[data-dynamic-compaction-done]")?.textContent).toBe(
            language.dynamicSectionCompaction.compacted("800", "520", 4),
        );
        expect(q("[data-dynamic-compaction-preview]")).toBeNull();
        await click("open");
        expect(button("now").disabled).toBe(true);
        expect(button("schedule").disabled).toBe(true);
    });

    it("shows a stale refusal and reads the section again instead of overwriting it", async () => {
        let reads = 0;
        serve({
            get: () => Response.json(held({ stamp: `${3 + reads++}:r1` })),
            post: () => Response.json({ error: "changed", reason: "stale" }, { status: 409 }),
        });
        await show();
        await click("open");
        await click("now");
        expect(q("[data-dynamic-compaction-refusal]")?.dataset.dynamicCompactionRefusal).toBe("stale");
        expect(calls.map(({ method }) => method)).toEqual(["GET", "GET", "POST", "GET"]);
        expect(mocks.alertError).not.toHaveBeenCalled();
    });

    it("schedules a compaction for the cache's end and cancels the schedule", async () => {
        serve({
            get: () => Response.json(held()),
            post: () => Response.json({ outcome: "scheduled", preview: held({ stamp: "4:r1", scheduled: true }) }),
            del: () => Response.json({ outcome: "unscheduled", preview: held({ stamp: "5:r1" }) }),
        });
        vi.useFakeTimers({ toFake: ["Date"], now: COMMITTED_AT });
        try {
            await show();
            await click("open");
            await click("schedule");
            expect(changing()[0].body).toMatchObject({ stamp: "3:r1", when: "expiry" });
            const time = new Date(COMMITTED_AT + 300_000).toLocaleTimeString(undefined, {
                hour: "2-digit",
                minute: "2-digit",
            });
            expect(q("[data-dynamic-compaction-scheduled]")?.textContent).toContain(
                language.dynamicSectionCompaction.scheduled(time),
            );
            await click("unschedule");
            expect(changing().at(-1)).toEqual({ method: "DELETE", path: `${DYNAMIC_COMPACTION_PATH}/c/k/schedule` });
            expect(q("[data-dynamic-compaction-scheduled]")).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it("says when nothing would be freed, nothing can be estimated, or no expiry is assumed", async () => {
        const s = language.dynamicSectionCompaction;
        serve({
            get: () =>
                Response.json(
                    held({
                        estimate: {
                            sent: usage(0, 500, 0),
                            compacted: usage(0, 500, 0),
                            offLoreTokens: 0,
                            cacheTtlMs: 0,
                        },
                    }),
                ),
        });
        await show();
        await click("open");
        expect(row("freed")).toBe(s.nothingFreed);
        expect(button("now").disabled).toBe(true);
        expect(button("schedule").disabled).toBe(true);
        expect(q("[data-dynamic-compaction-no-expiry]")?.textContent).toBe(s.noExpiry);
        unmount(mounted!);

        serve({ get: () => Response.json(held({ estimate: undefined })) });
        mounted = mount(DynamicCompactionPanel, { target, props: { chatRef: ref } });
        await settle();
        await click("open");
        expect(q("[data-dynamic-compaction-no-estimate]")?.textContent).toBe(s.noEstimate);
        expect(q("[data-dynamic-compaction-now]")).toBeNull();
        unmount(mounted!);

        serve({ get: () => Response.json({ held: false, busy: false }) });
        mounted = mount(DynamicCompactionPanel, { target, props: { chatRef: ref } });
        await settle();
        await click("open");
        expect(q("[data-dynamic-compaction-empty]")?.textContent).toBe(s.noSection);
        expect(changing()).toEqual([]);
    });

    it("refuses a compaction now when the lorebook changed since the last reply, but still schedules", async () => {
        const estimate = { ...held().estimate, sourcesChanged: true as const };
        serve({ get: () => Response.json(held({ estimate })) });
        await show();
        await click("open");
        expect(q("[data-dynamic-compaction-sources-changed]")?.textContent).toBe(
            language.dynamicSectionCompaction.sourcesChanged,
        );
        expect(button("now").disabled).toBe(true);
        expect(button("schedule").disabled).toBe(false);
    });

    it("keeps a schedule's cancellation off while a reply is generated", async () => {
        serve({ get: () => Response.json(held({ scheduled: true, busy: true })) });
        await show();
        expect(button("unschedule").disabled).toBe(true);
        button("unschedule").click();
        await settle();
        expect(changing()).toEqual([]);
    });

    it("keeps both actions off while a reply is generated", async () => {
        serve({ get: () => Response.json(held()) });
        await show({ generating: true });
        await click("open");
        expect(button("now").disabled).toBe(true);
        expect(button("schedule").disabled).toBe(true);
        expect(q("[data-dynamic-compaction-busy]")?.textContent).toBe(language.dynamicSectionCompaction.busy);
    });

    it("shows a failed request as an error and keeps the preview", async () => {
        serve({
            get: () => Response.json(held()),
            post: () => Response.json({ error: "boom" }, { status: 500 }),
        });
        await show();
        await click("open");
        await click("now");
        expect(mocks.alertError).toHaveBeenCalledWith(language.dynamicSectionCompaction.failed("boom"));
        expect(q("[data-dynamic-compaction-done]")).toBeNull();
    });

    it("reads in Korean", async () => {
        await changeLanguage("ko");
        serve({ get: () => Response.json(held()) });
        await show();
        expect(button("open").textContent).toBe("동적 구간 압축");
        await click("open");
        expect(button("now").textContent).toBe("지금 압축");
        expect(button("schedule").textContent).toBe("캐시 만료 시 압축");
        expect(target.textContent).toContain("확보 공간");
    });
});
