// @vitest-environment happy-dom

import { flushSync, mount, unmount, type Component } from "svelte";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());

import { language } from "src/lang";
import { reactiveProps } from "src/lib/UI/tests/reactiveProps.svelte";
import type { SerializableHypaV3Data } from "src/ts/process/memory/hypav3";
import ModalHeader from "./modal-header.svelte";
import TagManagerModal from "./tag-manager-modal.svelte";
import type { SearchState, TagManagerState } from "./types";

let target: HTMLDivElement;
const mounted: ReturnType<typeof mount>[] = [];

/** Mounts as the modal does: the component and the test share the same bound state. */
function render<T extends Record<string, unknown>>(component: Component<any>, initial: T): T {
    const props = reactiveProps(initial);
    mounted.push(mount(component, { target, props }));
    flushSync();
    return props;
}

function iconButton(icon: string) {
    return target.querySelector<HTMLButtonElement>(`button:has(.lucide-${icon})`)!;
}

beforeEach(() => {
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
    document.body.replaceChildren();
});

describe("tag manager", () => {
    function openTagManager(...tagLists: string[][]) {
        const hypaV3Data: SerializableHypaV3Data = {
            summaries: tagLists.map((tags, index) => ({
                text: `Summary ${index}`,
                chatMemos: [],
                isImportant: false,
                tags,
            })),
        };
        const tagManagerState: TagManagerState = {
            isOpen: true,
            currentSummaryIndex: 0,
            editingTag: "",
            editingTagIndex: -1,
        };
        return render(TagManagerModal, { readOnly: false, hypaV3Data, tagManagerState });
    }
    const addInput = () =>
        target.querySelector<HTMLInputElement>(`input[placeholder="${language.hypaV3Modal.newTagName}"]`)!;
    const editInput = () => target.querySelector<HTMLInputElement>("input:not([placeholder])")!;
    function type(input: HTMLInputElement, value: string) {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    }

    it("adds the typed name without disturbing an inline edit in progress", () => {
        const { hypaV3Data } = openTagManager(["sea", "storm"]);
        type(addInput(), "harbor");

        iconButton("square-pen").click();
        flushSync();
        expect(editInput().value).toBe("sea");
        expect(addInput().value).toBe("harbor");

        type(editInput(), "ocean");
        [...target.querySelectorAll("button")].find((b) => b.textContent?.trim() === language.add)!.click();
        flushSync();
        expect(hypaV3Data.summaries[0].tags).toEqual(["sea", "storm", "harbor"]);
        expect(editInput().value).toBe("ocean");

        iconButton("check").click();
        flushSync();
        expect(hypaV3Data.summaries[0].tags).toEqual(["ocean", "storm", "harbor"]);
    });

    it.each<{ leave: string; run: (state: TagManagerState) => void }>([
        { leave: "its own close button", run: () => iconButton("x").click() },
        {
            leave: "a reset by the modal",
            run: (state) => Object.assign(state, { isOpen: false, currentSummaryIndex: -1, editingTag: "" }),
        },
        { leave: "a move to another summary", run: (state) => (state.currentSummaryIndex = 1) },
    ])("drops an unsaved new tag name after $leave", ({ run }) => {
        const { tagManagerState } = openTagManager(["sea"], ["storm"]);
        type(addInput(), "harbor");

        run(tagManagerState);
        flushSync();
        Object.assign(tagManagerState, { isOpen: true, currentSummaryIndex: 1 });
        flushSync();

        expect(addInput().value).toBe("");
    });
});

describe("header search", () => {
    /** Finishes the click's promises; Node reports an unhandled rejection once the microtask queue is empty. */
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    function renderHeader() {
        return render(ModalHeader, {
            readOnly: false,
            searchState: null as SearchState,
            filterImportant: false,
            dropdownOpen: false,
            filterSelected: false,
        });
    }

    it("focuses the search input once it is rendered", async () => {
        const props = renderHeader();
        const input = document.createElement("input");
        target.append(input);
        iconButton("search").click();
        props.searchState.ref = input;
        await settle();
        expect(document.activeElement).toBe(input);
    });

    it.each<{ closer: string; close: (props: { searchState: SearchState }) => void }>([
        { closer: "a second click", close: () => iconButton("search").click() },
        { closer: "the modal", close: (props) => (props.searchState = null) },
    ])("stays closed without an error when $closer closes it before it is rendered", async ({ close }) => {
        const rejected = vi.fn();
        process.on("unhandledRejection", rejected);
        onTestFinished(() => void process.off("unhandledRejection", rejected));
        const props = renderHeader();
        iconButton("search").click();
        close(props);
        await settle();
        expect(rejected).not.toHaveBeenCalled();
        expect(props.searchState).toBeNull();
    });
});
