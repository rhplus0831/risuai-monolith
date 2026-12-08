import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("src/ts/network/generationJobs", async () =>
    (await import("src/ts/network/tests/generationJobsMock")).createGenerationJobsMock({
        generationClientId: () => "self",
    }),
);
vi.mock("src/ts/storage/resourceClient", async () =>
    (await import("src/ts/storage/tests/resourceClientMock")).createResourceClientMock(),
);
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock(),
);

let remote: typeof import("src/ts/network/remoteSend");
let handoff: typeof import("src/ts/network/handoff");
let target: HTMLDivElement;
let component: ReturnType<typeof mount>;

beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    remote = await import("src/ts/network/remoteSend");
    handoff = await import("src/ts/network/handoff");
    const { default: RemoteHostControls } = await import("./RemoteHostControls.svelte");
    target = document.createElement("div");
    document.body.append(target);
    component = mount(RemoteHostControls, { target });
    flushSync();
});

afterEach(async () => {
    await unmount(component);
    target.remove();
    handoff.replaceConnectedClients([]);
    localStorage.clear();
});

const rows = () => [...target.querySelectorAll<HTMLElement>("[data-host-row]")];
const rowNamed = (name: string) =>
    rows().find((row) => row.querySelector("[data-host-name]")?.textContent?.trim() === name)!;
const choice = (row: HTMLElement) => row.querySelector<HTMLInputElement>("[data-host-choice]")!;
const badge = (row: HTMLElement) => row.querySelector<HTMLElement>("[data-host-state]");
const status = () => target.querySelector<HTMLElement>("[data-remote-send-status]")!;
const checkbox = (label: string) =>
    [...target.querySelectorAll("label")]
        .find((entry) => entry.textContent?.trim() === label)!
        .querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const enabledSwitch = () => checkbox("Send through a remote host");

it("lists connected hosts by name with tab counts, excludes this tab and non-hosts, and shows an empty list message", () => {
    handoff.replaceConnectedClients([
        { clientId: "self", name: "This tab", worker: true, host: true },
        { clientId: "desk-a", name: "Desk", worker: false, host: true },
        { clientId: "desk-b", name: "Desk", worker: true, host: true },
        { clientId: "desk-worker", name: "Desk", worker: true, host: false },
        { clientId: "phone", name: "Phone", worker: true },
        { clientId: "laptop", name: "Laptop", worker: false, host: true },
    ]);
    flushSync();
    expect(
        rows()
            .map((row) => row.querySelector("[data-host-name]")?.textContent?.trim())
            .sort(),
    ).toEqual(["Desk (2 tabs)", "Laptop"]);
    expect(target.textContent).not.toContain("No hosts connected.");

    handoff.replaceConnectedClients([
        { clientId: "self", name: "This tab", worker: true, host: true },
        { clientId: "phone", name: "Phone", worker: true },
    ]);
    flushSync();
    expect(rows()).toHaveLength(0);
    expect(target.textContent).toContain("No hosts connected.");
});

it("defaults remote send off and fallback on, and writes the switches and the host chosen by its radio", () => {
    const enabled = enabledSwitch();
    const fallback = checkbox("Send from this device if the host cannot take the send");
    expect(enabled.checked).toBe(false);
    expect(get(remote.remoteSend)).toBe(false);
    expect(fallback.checked).toBe(true);
    expect(get(remote.remoteSendFallback)).toBe(true);
    // The host is chosen from the list only: no field takes a typed name.
    expect(target.querySelector('input[type="text"]')).toBeNull();

    enabled.click();
    fallback.click();
    flushSync();
    expect(get(remote.remoteSend)).toBe(true);
    expect(get(remote.remoteSendFallback)).toBe(false);

    // A host that connects after the switch was turned on is left for the user to pick.
    handoff.replaceConnectedClients([{ clientId: "desk", name: "Desk", worker: false, host: true }]);
    flushSync();
    const radio = choice(rowNamed("Desk"));
    expect(radio.type).toBe("radio");
    expect(radio.checked).toBe(false);
    expect(get(remote.remoteSendHost)).toBe("");
    radio.click();
    flushSync();
    expect(get(remote.remoteSendHost)).toBe("Desk");
    expect(choice(rowNamed("Desk")).checked).toBe(true);
});

it("names where sends go under the switch and marks the chosen row with the same state", () => {
    const state = () => [status().dataset.remoteSendStatus, status().textContent?.trim()];
    expect(state()).toEqual(["off", "Sends run on this device"]);

    handoff.replaceConnectedClients([
        { clientId: "desk", name: "Desk", worker: false, host: true },
        { clientId: "laptop", name: "Laptop", worker: false, host: true },
    ]);
    remote.remoteSendHost.set("Desk");
    flushSync();
    // Chosen with the switch off: the row says so instead of reading as the host in use.
    expect(state()).toEqual(["off", "Sends run on this device"]);
    expect(choice(rowNamed("Desk")).checked).toBe(true);
    expect([badge(rowNamed("Desk"))?.dataset.hostState, badge(rowNamed("Desk"))?.textContent?.trim()]).toEqual([
        "off",
        "Selected · Remote send off",
    ]);
    expect(choice(rowNamed("Laptop")).checked).toBe(false);
    expect(badge(rowNamed("Laptop"))).toBeNull();

    remote.remoteSend.set(true);
    flushSync();
    expect(state()).toEqual(["connected", "Sends go through Desk · Connected"]);
    expect([badge(rowNamed("Desk"))?.dataset.hostState, badge(rowNamed("Desk"))?.textContent?.trim()]).toEqual([
        "inUse",
        "In use",
    ]);
    expect(badge(rowNamed("Laptop"))).toBeNull();

    handoff.replaceConnectedClients([{ clientId: "laptop", name: "Laptop", worker: false, host: true }]);
    flushSync();
    expect(state()).toEqual(["away", "Sends go through Desk · Not connected"]);
    expect([badge(rowNamed("Desk"))?.dataset.hostState, badge(rowNamed("Desk"))?.textContent?.trim()]).toEqual([
        "away",
        "Not connected",
    ]);

    remote.remoteSendHost.set("");
    flushSync();
    expect(state()).toEqual(["none", "No host chosen"]);
    expect(rows().every((row) => badge(row) === null && !choice(row).checked)).toBe(true);

    // The empty name is an unnamed host's name, so that host is the one in use.
    handoff.replaceConnectedClients([{ clientId: "bare", name: "", worker: false, host: true }]);
    flushSync();
    expect(state()).toEqual(["connected", "Sends go through Unnamed host · Connected"]);
    expect(badge(rowNamed("Unnamed host"))?.dataset.hostState).toBe("inUse");
});

it("picks the only connected host when the switch is turned on with none chosen, and leaves any other case alone", () => {
    const turnOn = () => {
        remote.remoteSend.set(false);
        flushSync();
        enabledSwitch().click();
        flushSync();
        expect(get(remote.remoteSend)).toBe(true);
    };
    handoff.replaceConnectedClients([{ clientId: "desk", name: "Desk", worker: false, host: true }]);
    flushSync();
    turnOn();
    expect(get(remote.remoteSendHost)).toBe("Desk");
    expect(status().dataset.remoteSendStatus).toBe("connected");

    // Two candidates: the choice is the user's.
    remote.remoteSendHost.set("");
    handoff.replaceConnectedClients([
        { clientId: "desk", name: "Desk", worker: false, host: true },
        { clientId: "laptop", name: "Laptop", worker: false, host: true },
    ]);
    flushSync();
    turnOn();
    expect(get(remote.remoteSendHost)).toBe("");
    expect(status().dataset.remoteSendStatus).toBe("none");

    // A remembered host that is away keeps the choice, even with one other host connected.
    remote.remoteSendHost.set("Tower");
    handoff.replaceConnectedClients([{ clientId: "desk", name: "Desk", worker: false, host: true }]);
    flushSync();
    turnOn();
    expect(get(remote.remoteSendHost)).toBe("Tower");
    expect(status().dataset.remoteSendStatus).toBe("away");
});

it("keeps a chosen host that is not connected in its own row, which Clear empties", () => {
    const awayRow = () => target.querySelector<HTMLElement>("[data-away-host]");
    // No name chosen: nothing to keep, and the empty name is not shown as an absent host.
    expect(awayRow()).toBeNull();
    expect(target.textContent).toContain("No hosts connected.");

    remote.remoteSendHost.set("Desk");
    flushSync();
    expect(awayRow()?.querySelector("[data-host-name]")?.textContent?.trim()).toBe("Desk");
    expect(badge(awayRow()!)?.textContent?.trim()).toBe("Not connected");
    expect(choice(awayRow()!).checked).toBe(true);
    expect(target.textContent).not.toContain("No hosts connected.");

    // Connected again: its ordinary row carries the choice, and the absent row goes.
    handoff.replaceConnectedClients([{ clientId: "desk", name: "Desk", worker: false, host: true }]);
    flushSync();
    expect(awayRow()).toBeNull();
    expect(rows()).toHaveLength(1);
    expect(choice(rowNamed("Desk")).checked).toBe(true);

    // Another host connected instead: both rows show, and Clear drops only the remembered name.
    handoff.replaceConnectedClients([{ clientId: "laptop", name: "Laptop", worker: false, host: true }]);
    flushSync();
    expect(rows()).toHaveLength(2);
    awayRow()!.querySelector("button")!.click();
    flushSync();
    expect(get(remote.remoteSendHost)).toBe("");
    expect(awayRow()).toBeNull();
    expect(rows()).toHaveLength(1);
});
