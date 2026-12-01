import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect } from "vitest";
import {
    bootRecords,
    CHARACTERS_KIND,
    findLiveWrappers,
    flush,
    isAccessorView,
    isStateProxy,
    isTrackedWrapper,
    keyOf,
    liveRecord,
    PRESETS_KIND,
    queuedKeys,
    resetProjection,
    stats,
    type Candidate,
} from "./projectionHarness.svelte";
import { StoreBackedServer } from "./storeBackedServer";

type Mounted = ReturnType<typeof mount>;

export const CHA = "cha-spike";
export const LORE_SIZE = 300;
const KINDS = ["ui", "providers", "secrets", "llmSecrets", PRESETS_KIND, CHARACTERS_KIND];
export const PRESETS = keyOf(PRESETS_KIND, "main");
export const CHAR = keyOf(CHARACTERS_KIND, CHA);

/** The plaintext credentials the server holds; no batch body may ever carry one. */
export const PLAINTEXT = {
    openAIKey: "sk-spike-plaintext-openai-0000001",
    google: "ya29-spike-plaintext-google-00001",
    horde: "horde-spike-plaintext-key-000001",
};

export function loreEntry(index: number) {
    return {
        key: `key-${index}`,
        secondkey: "",
        insertorder: 100 + index,
        comment: `entry ${String(index).padStart(3, "0")}`,
        content: `content ${index}`,
        mode: "normal",
        alwaysActive: false,
        selective: false,
    };
}

function seed(server: StoreBackedServer) {
    server.set("ui", "main", {
        customCSS: "body { color: red; }",
        customQuotes: true,
        customQuotesData: ["«", "»", "‹", "›"],
    });
    server.set("providers", "main", { requestRetrys: 2 });
    server.set("secrets", "main", { deeplXOptions: { url: "https://deeplx.local", token: "" } });
    server.set("llmSecrets", "main", {
        openAIKey: PLAINTEXT.openAIKey,
        google: { accessToken: PLAINTEXT.google, projectId: "proj-1" },
        hordeConfig: { apiKey: PLAINTEXT.horde, model: "horde-model", softPrompt: "" },
    });
    server.set(PRESETS_KIND, "main", [
        {
            id: "a",
            name: "Preset A",
            temperature: 80,
            maxResponse: 4000,
            promptSettings: {
                assistantPrefill: "",
                postEndInnerFormat: "a-format",
                sendChatAsSystem: false,
                sendName: false,
                utilOverride: false,
                customChainOfThought: false,
                maxThoughtTagDepth: -1,
            },
            reverseProxyOobaArgs: { mode: "instruct", name1_instruct: "a-user" },
            seperateParameters: {
                memory: {},
                emotion: {},
                translate: {},
                otherAx: {},
                overrides: { "model-x": { temperature: 70 } },
            },
        },
        {
            id: "b",
            name: "Preset B",
            temperature: 50,
            maxResponse: 8000,
            reverseProxyOobaArgs: { mode: "chat", name1_instruct: "b-user" },
            // A `null` container the normalizer keeps (`PRESET_NULLABLE_FIELDS`); a prompt field, since
            // the prototype's `presets` record stores prompt fields only.
            dynamicOutput: null,
        },
    ]);
    server.set(CHARACTERS_KIND, CHA, {
        type: "character",
        chaId: CHA,
        name: "Spike",
        desc: "the description",
        firstMessage: "hello",
        // A field that is not a character default (a deleted default is saved as its default), for the
        // delete case.
        replaceGlobalNote: "the note",
        globalLore: Array.from({ length: LORE_SIZE }, (_, index) => loreEntry(index)),
    });
}

export function setupProjectionBindingsTests() {
    let server: StoreBackedServer;
    const mounted: Mounted[] = [];

    beforeEach(async () => {
        resetProjection();
        server = await StoreBackedServer.create();
        seed(server);
        await bootRecords(server, KINDS);
    });

    afterEach(async () => {
        const instances = mounted.splice(0);
        await Promise.all(instances.map((instance) => unmount(instance)));
        document.body.replaceChildren();
        server.close();
        resetProjection();
    });

    function render(component: Parameters<typeof mount>[0], props: Record<string, unknown>) {
        const target = document.createElement("div");
        document.body.appendChild(target);
        const instance = mount(component, { target, props });
        mounted.push(instance);
        flushSync();
        const input = <T extends Element = HTMLInputElement>(selector = "input") => {
            const element = target.querySelector<T>(selector);
            expect(element, `Expected ${selector} to be rendered`).not.toBeNull();
            return element as T;
        };
        return { target, input, instance };
    }

    return { getServer: () => server, render };
}

/** A user edit: the value changes and `input` fires; effects are not flushed. */
export function typeInto(element: HTMLInputElement, value: string) {
    element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
}

/** The plain JSON of a record as the store holds it now. */
export function recordJson(kind: string, id = "main"): any {
    return JSON.parse(JSON.stringify(liveRecord(kind, id)));
}

/** `JSON.parse` of a record's JSON with `edit` applied (a server copy for `applyRaw`). */
export function edited(kind: string, id: string, edit: (data: any) => void): any {
    const data = recordJson(kind, id);
    edit(data);
    return data;
}

/**
 * "Captured as one write": at least one `queueRecordWrite` call for exactly `key`, nothing queued
 * for any other key, and exactly one op for that record in the next flush's batch (accepted).
 */
export async function capture(key: string) {
    const calls = stats.queueCalls.get(key) ?? 0;
    const otherKeys = queuedKeys().filter((other) => other !== key);
    // The live records (not a snapshot) hold no wrapper or view, after every write any case
    // captures.
    expect(findLiveWrappers()).toEqual([]);
    const sent = stats.bodies.length;
    const report = await flush();
    // Every body this flush sent, checked before any counter reset.
    for (const body of stats.bodies.slice(sent)) {
        expectNoCredential(body);
    }
    const opKeys = report.ops.map((op) => keyOf(op.kind, op.id));
    return {
        calls,
        otherKeys,
        opKeys,
        report,
        captured:
            calls > 0 && otherKeys.length === 0 && opKeys.length === 1 && opKeys[0] === key && report.status === 200,
    };
}

/** Every plaintext credential the suite writes or seeds. */
export const CREDENTIALS = [
    ...Object.values(PLAINTEXT),
    "sk-new-plaintext-0000000002",
    "ya29-new-plaintext-0000002",
    "horde-new-plaintext-000002",
    "ya29-whole-plaintext-000009",
    "oai-whole-plaintext-000001",
    "oai-entry-plaintext-000003",
    "pk-a-plaintext-0000000001",
];

/** A batch body never carries a plaintext credential or a masked leaf. */
function expectNoCredential(body: string) {
    for (const secret of CREDENTIALS) {
        expect(body).not.toContain(secret);
    }
    expect(body).not.toContain('"set":');
    expect(body).not.toContain('"hint":');
}

/** Whether any nested value of a snapshot is a wrapper, a view, or a Svelte proxy. */
export function leaks(value: unknown, seen = new Set<unknown>()): string[] {
    if (typeof value !== "object" || value === null || seen.has(value)) {
        return [];
    }
    seen.add(value);
    const found: string[] = [];
    if (isTrackedWrapper(value) || isAccessorView(value) || isStateProxy(value)) {
        found.push("leak");
    }
    for (const key of Object.keys(value)) {
        found.push(...leaks((value as Record<string, unknown>)[key], seen));
    }
    return found;
}

/** The index of a preset in the current record. */
export function presetIndex(id: string): number {
    return (liveRecord(PRESETS_KIND) as any[]).findIndex((preset) => preset.id === id);
}

export const livePreset = (id: string) => (liveRecord(PRESETS_KIND) as any[])[presetIndex(id)];
export const liveChar = () => liveRecord<any>(CHARACTERS_KIND, CHA);

/** The results each mode shows; `tracked` is expected to pass everything. */
export const onlyTracked = (candidate: Candidate) => candidate !== "accessor";
