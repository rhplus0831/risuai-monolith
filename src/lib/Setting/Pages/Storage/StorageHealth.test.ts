import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import { language } from "src/lang";
import { alertConfirm, alertError } from "src/ts/alert";
import { readStorageReport } from "src/ts/storage/assetLifecycleClient";
import { repairDataHealth, scanDataHealth } from "src/ts/storage/dataHealthClient";
import * as resourceSync from "src/ts/storage/resourceSync.svelte";
import { deferred } from "src/ts/storage/tests/fakeResourceServer";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import type { DataHealthReport } from "../../../../../shared/dataHealth.ts";
import StorageSettings from "../StorageSettings.svelte";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock(),
);
vi.mock("src/ts/storage/resourceClient", async () =>
    (await import("src/ts/storage/tests/resourceClientMock")).createResourceClientMock(),
);
vi.mock("src/ts/storage/assetLifecycleClient", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/storage/assetLifecycleClient")>()),
    readStorageReport: vi.fn<typeof readStorageReport>(),
}));
vi.mock(
    "src/ts/storage/dataHealthClient",
    () =>
        ({
            scanDataHealth: vi.fn<typeof scanDataHealth>(),
            repairDataHealth: vi.fn<typeof repairDataHealth>(),
        }) satisfies typeof import("src/ts/storage/dataHealthClient"),
);

it("shows Data Health and waits for a successful save before applying the confirmed repair", async ({
    onTestFinished,
}) => {
    vi.useFakeTimers();
    onTestFinished(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });
    installFlatDatabase({ characters: [] });
    vi.mocked(readStorageReport).mockResolvedValue({
        version: 1,
        generatedAt: null,
        complete: true,
        reasons: [],
        running: false,
        disk: null,
        usage: { assetsOnDisk: 0, resourcesDb: 0, snapshots: 0, thumbnails: 0, staging: 0, unmanaged: 0 },
        referenced: { logicalBytes: 0, dedupedBytes: 0, savings: 0, count: 0 },
        unreferenced: { count: 0, bytes: 0, pastGrace: { count: 0, bytes: 0 }, candidates: [], total: 0 },
        orphanInlays: { count: 0, bytes: 0, records: [], total: 0 },
        owners: [],
        snapshots: [],
    });
    const orphan = { code: "orphan_chat", severity: "warning", repairAction: "remove_orphan_chats" } as const;
    const order = {
        code: "orphan_chat_order",
        severity: "warning",
        repairAction: "remove_orphan_chat_orders",
    } as const;
    const afterRepair: DataHealthReport = {
        epoch: "scan-epoch",
        scannedAt: 1000,
        integrity: "ok",
        totalFindings: 1,
        categories: [{ ...order, count: 1 }],
        findings: [{ ...order, kind: "chatOrders", id: "missing-owner", detail: "missing-owner" }],
        truncated: false,
    };
    vi.mocked(scanDataHealth).mockResolvedValue({
        ...afterRepair,
        totalFindings: 2,
        categories: [{ ...orphan, count: 1 }, ...afterRepair.categories],
        findings: [
            { ...orphan, kind: "chats", id: "orphan-id", characterId: "missing-owner", detail: "missing-owner" },
            ...afterRepair.findings,
        ],
    });
    vi.mocked(repairDataHealth).mockResolvedValue({
        snapshotId: "safety-snapshot",
        repaired: { remove_orphan_chats: 1 },
        report: afterRepair,
    });
    const saving = deferred();
    const flush = vi
        .spyOn(resourceSync, "flushResources")
        .mockImplementationOnce(async () => {
            await saving.promise;
            throw new Error("Pending changes could not be saved");
        })
        .mockResolvedValue({ discarded: [], refused: [] });

    const target = document.createElement("div");
    document.body.append(target);
    const mounted = mount(StorageSettings, { target });
    onTestFinished(async () => {
        await unmount(mounted);
        target.remove();
    });
    const section = target.querySelector('[data-settings-section="storage.health"]')!;
    const copy = language.storagePage.health;
    const button = (label: string) =>
        [...section.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
    const settle = async () => {
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
    };

    await settle();
    expect(section.querySelector("h3")?.textContent).toBe(copy.title);
    expect(button(copy.scan).disabled).toBe(false);
    expect(scanDataHealth).not.toHaveBeenCalled();
    button(copy.scan).click();
    await settle();
    expect(scanDataHealth).toHaveBeenCalledExactlyOnceWith();
    expect(section.textContent).toContain(copy.integrityOk);
    expect(section.textContent).toContain(copy.categories.orphan_chat);
    expect(section.textContent).toContain(copy.categories.orphan_chat_order);
    expect(section.textContent).toContain("chats / orphan-id / missing-owner");
    expect(button(copy.repair).disabled).toBe(true);

    const orphanCheckbox = section.querySelector<HTMLInputElement>(
        `input[aria-label="${copy.categories.orphan_chat}"]`,
    )!;
    orphanCheckbox.click();
    flushSync();
    expect(button(copy.repair).disabled).toBe(false);
    vi.mocked(alertConfirm).mockResolvedValueOnce(false).mockResolvedValue(true);
    button(copy.repair).click();
    await settle();
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(copy.confirm);
    expect(flush).not.toHaveBeenCalled();
    expect(repairDataHealth).not.toHaveBeenCalled();

    button(copy.repair).click();
    await settle();
    expect(flush).toHaveBeenCalledExactlyOnceWith();
    expect(button(copy.repair).disabled).toBe(true);
    expect(orphanCheckbox.disabled).toBe(true);
    expect(repairDataHealth).not.toHaveBeenCalled();

    saving.resolve();
    await settle();
    expect(alertError).toHaveBeenCalledExactlyOnceWith("Error: Pending changes could not be saved");
    expect(repairDataHealth).not.toHaveBeenCalled();
    expect(button(copy.scan).disabled).toBe(false);
    expect(button(copy.repair).disabled).toBe(false);
    expect(orphanCheckbox.checked).toBe(true);

    button(copy.repair).click();
    await settle();
    expect(flush).toHaveBeenCalledTimes(2);
    expect(repairDataHealth).toHaveBeenCalledExactlyOnceWith({ actions: ["remove_orphan_chats"] }, "scan-epoch");
    expect(section.textContent).toContain(copy.snapshotCreated.replace("{id}", "safety-snapshot"));
    expect(section.textContent).not.toContain("orphan-id");
    expect(section.textContent).toContain("chatOrders / missing-owner");
    expect(button(copy.repair).disabled).toBe(true);

    const orderCheckbox = section.querySelector<HTMLInputElement>(
        `input[aria-label="${copy.categories.orphan_chat_order}"]`,
    )!;
    orderCheckbox.click();
    flushSync();
    vi.mocked(alertError).mockClear();
    vi.mocked(repairDataHealth).mockResolvedValueOnce({
        snapshotId: "partial-safety-snapshot",
        repaired: { remove_orphan_chat_orders: 1 },
        report: null,
        rescanError: "Worker exited unexpectedly",
    });
    button(copy.repair).click();
    await settle();
    expect(section.textContent).toContain(copy.snapshotCreated.replace("{id}", "partial-safety-snapshot"));
    expect(section.textContent).not.toContain("chatOrders / missing-owner");
    expect(alertError).toHaveBeenCalledExactlyOnceWith(
        copy.rescanFailed.replace("{id}", "partial-safety-snapshot").replace("{error}", "Worker exited unexpectedly"),
    );
});
