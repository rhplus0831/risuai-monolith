import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writable } from "svelte/store";
import {
    applyOnboardingAnswers,
    createOnboarding,
    createOnboardingQuestion,
    getActiveOnboarding,
    getOptionValue,
    isOnboardingPending,
    isQuestionAnswered,
    markOnboardingDone,
    normalizeOnboarding,
    onboardingActionAttr,
    onboardingVarModeAttr,
    onboardingVarNameAttr,
    onboardingVarValueAttr,
    parseMultipleValue,
    readFormAnswers,
    readOnboardingVar,
    stringifyMultipleValue,
    toggleMultipleValue,
} from "./onboarding";
import { normalizeCharacter } from "../../shared/characters.ts";
import { normalizeCharacterOnboardingRecord } from "../../shared/onboarding.ts";
import { setChatVarOf } from "./parser/chatVar.svelte";
import { parseOnboardingHTML, trimMarkdown } from "./parser/parser.svelte";
import { holdsClosedMedia } from "./parser/remoteMedia";
import { allowCssImportHost, resetCssImportTrustState } from "./parser/cssImportTrust.svelte";
import { characterList, findCharacter } from "./storage/characterStore.svelte";
import { currentChatRef, findChat, forgetCharacter, selectChat } from "./storage/chatStore.svelte";
import { selectCharacter } from "./storage/selection.svelte";
import { settings } from "./storage/settingsViews.svelte";
import { installFlatDatabaseWithChats } from "./storage/tests/installFlatDatabase";

const mockSafeMode = vi.hoisted(() => ({ store: null as unknown as ReturnType<typeof writable<boolean>> }));

vi.mock(import("./storage/database.svelte"), () => ({ appVer: "2026.12.242" }) as any);
vi.mock(import("./globalApi.svelte"), async () =>
    (await import("./tests/globalApiMock")).createGlobalApiMock({ getFileSrc: () => Promise.resolve("") }),
);
vi.mock(import("./stores.svelte"), async () => {
    const store = writable(false);
    mockSafeMode.store = store;
    return (await import("./tests/storesMock")).createStoresMock({ SafeModeStore: store });
});

const ref = { chaId: "char-1", chatId: "chat-1" };

function installCharacter(onboarding?: Record<string, unknown>, scriptstate: Record<string, string> = {}) {
    installFlatDatabaseWithChats({
        username: "Alice",
        globalChatVariables: {},
        templateDefaultVariables: "",
        characters: [
            {
                type: "character",
                chaId: "char-1",
                name: "Bob",
                firstMessage: "Hello",
                defaultVariables: "class=warrior",
                emotionImages: [],
                additionalAssets: [],
                chatPage: 0,
                ...(onboarding ? { onboarding } : {}),
                chats: [
                    {
                        id: "chat-1",
                        name: "Chat 1",
                        note: "",
                        localLore: [],
                        fmIndex: -1,
                        scriptstate: { ...scriptstate },
                        message: [],
                    },
                ],
            },
        ],
    });
    selectCharacter("char-1");
    selectChat("char-1", "chat-1");
}

beforeEach(() => {
    mockSafeMode.store.set(false);
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
    installCharacter(undefined, { $class: "warrior" });
});

afterEach(() => {
    forgetCharacter("char-1", { discard: true });
    mockSafeMode.store.set(false);
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
    vi.restoreAllMocks();
});

describe("onboarding helpers and normalization", () => {
    it("creates defaults including full custom HTML and floating button fields", () => {
        const onboarding = createOnboarding();
        expect(onboarding).toMatchObject({
            enabled: true,
            mode: "form",
            title: "",
            description: "",
            questions: [],
            html: "",
            fullCustomHTML: false,
            floatingButton: false,
            floatingButtonHTML: "",
        });
        const question = createOnboardingQuestion();
        expect(question.id).toBeTruthy();
        expect(question.type).toBe("single");
        expect(question.options).toEqual([{ label: "", value: "" }]);
    });

    it("normalizes imported payloads and drops non-object values", () => {
        expect(normalizeOnboarding(null)).toBeUndefined();
        expect(normalizeOnboarding("bad")).toBeUndefined();
        expect(normalizeOnboarding([])).toBeUndefined();

        const normalized = normalizeOnboarding({
            enabled: true,
            mode: "html",
            fullCustomHTML: true,
            floatingButton: true,
            floatingButtonHTML: "<span>Open</span>",
            html: "<div>Hi</div>",
            questions: [
                {
                    title: "Pick",
                    type: "multiple",
                    varName: "tags",
                    required: true,
                    options: [{ label: "A", value: "" }, null],
                },
                "invalid",
            ],
        });
        expect(normalized).toMatchObject({
            enabled: true,
            mode: "html",
            title: "",
            description: "",
            fullCustomHTML: true,
            floatingButton: true,
            floatingButtonHTML: "<span>Open</span>",
            html: "<div>Hi</div>",
        });
        expect(normalized?.questions).toHaveLength(1);
        expect(normalized?.questions[0].id).toBeTruthy();
        expect(normalized?.questions[0].options).toEqual([{ label: "A", value: "" }]);
    });

    it("keeps valid onboarding reference intact and repairs malformed records deterministically", () => {
        const valid = createOnboarding();
        valid.questions = [createOnboardingQuestion()];
        expect(normalizeCharacterOnboardingRecord(valid)).toBe(valid);

        const repaired = normalizeCharacterOnboardingRecord({ enabled: true, questions: [{ varName: "v" }] });
        const repairedAgain = normalizeCharacterOnboardingRecord({ enabled: true, questions: [{ varName: "v" }] });
        expect(repaired).toEqual(repairedAgain);
        expect(repaired?.questions[0].id).toBe("q-0");

        const normalizedChar = normalizeCharacter({ chaId: "c", name: "C", onboarding: "bad" });
        expect(normalizedChar).not.toHaveProperty("onboarding");
    });

    it("ensures question IDs are unique across duplicates, fallback collisions, and repeat normalization", () => {
        const dupImported = normalizeOnboarding({
            enabled: true,
            mode: "form",
            questions: [
                { id: "q-1", title: "First", type: "text", varName: "first", options: [] },
                { id: "q-1", title: "Second", type: "text", varName: "second", options: [] },
            ],
        });
        expect(dupImported?.questions[0].id).toBe("q-1");
        expect(dupImported?.questions[1].id).not.toBe("q-1");
        expect(new Set(dupImported?.questions.map((q) => q.id)).size).toBe(2);

        const dupRecord = normalizeCharacterOnboardingRecord({
            enabled: true,
            mode: "form",
            questions: [
                { id: "q-1", title: "First", type: "text", varName: "first", options: [] },
                { id: "q-1", title: "Second", type: "text", varName: "second", options: [] },
            ],
        });
        expect(dupRecord?.questions.map((q) => q.id)).toEqual(["q-1", "q-1-1"]);
        expect(normalizeCharacterOnboardingRecord(dupRecord)).toBe(dupRecord);

        const fallbackCollision = normalizeCharacterOnboardingRecord({
            enabled: true,
            mode: "form",
            questions: [
                { title: "Missing id", type: "text", varName: "a", options: [] },
                { id: "q-0", title: "Existing q-0", type: "text", varName: "b", options: [] },
            ],
        });
        expect(fallbackCollision?.questions.map((q) => q.id)).toEqual(["q-0-1", "q-0"]);
        expect(normalizeCharacterOnboardingRecord(fallbackCollision)).toBe(fallbackCollision);

        const multiCollision = normalizeCharacterOnboardingRecord({
            enabled: true,
            mode: "form",
            questions: [
                { id: "q-0", title: "First", type: "text", varName: "a", options: [] },
                { id: "q-0", title: "Dup", type: "text", varName: "b", options: [] },
                { id: "q-0-1", title: "Reserved", type: "text", varName: "c", options: [] },
            ],
        });
        expect(multiCollision?.questions.map((q) => q.id)).toEqual(["q-0", "q-1", "q-0-1"]);
        expect(normalizeCharacterOnboardingRecord(multiCollision)).toBe(multiCollision);
    });

    it("filters groups, disabled onboarding, blank HTML, and empty forms in getActiveOnboarding", () => {
        expect(getActiveOnboarding({ type: "group", onboarding: createOnboarding() } as any)).toBeNull();
        expect(
            getActiveOnboarding({ type: "character", onboarding: { ...createOnboarding(), enabled: false } } as any),
        ).toBeNull();
        expect(
            getActiveOnboarding({
                type: "character",
                onboarding: { ...createOnboarding(), mode: "html", html: "   " },
            } as any),
        ).toBeNull();
        expect(getActiveOnboarding({ type: "character", onboarding: createOnboarding() } as any)).toBeNull();

        const htmlOnboarding = { ...createOnboarding(), mode: "html" as const, html: "<div>Welcome</div>" };
        expect(getActiveOnboarding({ type: "character", onboarding: htmlOnboarding } as any)).toBe(htmlOnboarding);
        expect(
            isOnboardingPending(
                { type: "character", onboarding: htmlOnboarding } as any,
                { onboardingDone: false } as any,
            ),
        ).toBe(true);
        expect(
            isOnboardingPending(
                { type: "character", onboarding: htmlOnboarding } as any,
                { onboardingDone: true } as any,
            ),
        ).toBe(false);
    });

    it("handles single, multiple, toggle, and required checks", () => {
        expect(parseMultipleValue(undefined)).toEqual([]);
        expect(parseMultipleValue("solo")).toEqual(["solo"]);
        expect(toggleMultipleValue(undefined, "a")).toBe(stringifyMultipleValue(["a"]));
        expect(toggleMultipleValue('["a"]', "b")).toBe('["a","b"]');
        expect(toggleMultipleValue('["a","b"]', "a")).toBe('["b"]');
        expect(getOptionValue({ label: "Label", value: "" })).toBe("Label");
        expect(getOptionValue({ label: "Label", value: "val" })).toBe("val");
        expect(isQuestionAnswered({ ...createOnboardingQuestion(), varName: "v", type: "multiple" }, { v: "[]" })).toBe(
            false,
        );
        expect(
            isQuestionAnswered({ ...createOnboardingQuestion(), varName: "v", type: "multiple" }, { v: '["a"]' }),
        ).toBe(true);
        expect(isQuestionAnswered({ ...createOnboardingQuestion(), varName: "v", type: "text" }, { v: "  " })).toBe(
            false,
        );
        expect(isQuestionAnswered({ ...createOnboardingQuestion(), varName: "v", type: "text" }, { v: "ok" })).toBe(
            true,
        );
    });

    it("routes variable writes and onboardingDone through chatStore", () => {
        const question = { ...createOnboardingQuestion(), varName: "class" };
        expect(readOnboardingVar("class", ref)).toBe("warrior");
        expect(readFormAnswers([question], ref)).toEqual({ class: "warrior" });

        applyOnboardingAnswers(currentChatRef()!, { class: "mage", traits: '["fast"]' });
        expect(findChat(ref)?.scriptstate).toMatchObject({ $class: "mage", $traits: '["fast"]' });
        expect(findChat(ref)?.onboardingDone).toBe(true);

        forgetCharacter("char-1", { discard: true });
        installCharacter(undefined, {});
        markOnboardingDone(currentChatRef()!);
        expect(findChat(ref)?.onboardingDone).toBe(true);
        expect(findChat(ref)?.scriptstate).toEqual({});
    });

    it("handles variable names matching Object.prototype properties safely", () => {
        const names = ["constructor", "toString", "__proto__"];
        const questions = names.map((varName) => ({
            ...createOnboardingQuestion(),
            varName,
            type: "text" as const,
            required: true,
        }));
        const emptyAnswers: Record<string, string> = {};
        for (const question of questions) {
            expect(isQuestionAnswered(question, emptyAnswers)).toBe(false);
        }

        const loaded = readFormAnswers(questions, ref);
        expect(Object.getPrototypeOf(loaded)).toBeNull();
        for (const question of questions) {
            expect(isQuestionAnswered(question, loaded)).toBe(false);
            loaded[question.varName] = `val-${question.varName}`;
            expect(isQuestionAnswered(question, loaded)).toBe(true);
        }

        applyOnboardingAnswers(currentChatRef()!, loaded);
        expect(findChat(ref)?.scriptstate).toMatchObject({
            $constructor: "val-constructor",
            $toString: "val-toString",
            $__proto__: "val-__proto__",
        });
    });
});

describe("parseOnboardingHTML", () => {
    const template = `
        <div class="card">
            <button
                ${onboardingVarNameAttr}="traits"
                ${onboardingVarValueAttr}="fast"
                ${onboardingVarModeAttr}="toggle"
                onclick="window.pwned = true"
            >Fast</button>
            <button ${onboardingActionAttr}="done">Start</button>
            <script>window.pwned = true</script>
            <span>Current: {{getvar::class}}</span>
            {{#when::class::vis::mage}}<p>Mage branch</p>{{:else}}<p>Other branch</p>{{/when}}
        </div>
    `;

    it("updates live CBS after chatStore variable writes, preserves onboarding attrs, and strips XSS", async () => {
        const char = findCharacter("char-1")!;
        if (char.type !== "character") throw new Error("expected character");

        const initial = await parseOnboardingHTML(template, char, { chatRef: ref });
        expect(initial).toContain("Current: warrior");
        expect(initial).toContain("Other branch");
        expect(initial).not.toContain("Mage branch");

        setChatVarOf(ref, "class", "mage");
        const updated = await parseOnboardingHTML(template, char, { chatRef: ref });
        expect(updated).toContain("Current: mage");
        expect(updated).toContain("Mage branch");
        expect(updated).not.toContain("Other branch");
        expect(updated).toContain(`${onboardingVarNameAttr}="traits"`);
        expect(updated).toContain(`${onboardingVarValueAttr}="fast"`);
        expect(updated).toContain(`${onboardingVarModeAttr}="toggle"`);
        expect(updated).toContain(`${onboardingActionAttr}="done"`);
        expect(updated).not.toContain("<script>");
        expect(updated).not.toContain("onclick=");
    });

    it("keeps all onboarding binding attributes stripped from ordinary chat messages", () => {
        const html = `<button ${onboardingVarNameAttr}="x" ${onboardingVarValueAttr}="1" ${onboardingVarModeAttr}="toggle" ${onboardingActionAttr}="done">Go</button>`;
        const sanitized = trimMarkdown(html);
        expect(sanitized).not.toContain(onboardingVarNameAttr);
        expect(sanitized).not.toContain(onboardingVarValueAttr);
        expect(sanitized).not.toContain(onboardingVarModeAttr);
        expect(sanitized).not.toContain(onboardingActionAttr);
    });

    it("closes unapproved remote media and filters unapproved CSS @import hosts", async () => {
        const char = characterList()[0];
        if (char.type !== "character") throw new Error("expected character");

        const html = `<style>@import url("https://evil.example/a.css"); .box { color: red; }</style><img src="https://tracker.example/p.png" />`;
        const rendered = await parseOnboardingHTML(html, char, { chatRef: ref });
        expect(rendered).not.toContain("evil.example");
        expect(rendered).toContain(".chattext .x-risu-box");
        expect(holdsClosedMedia(rendered)).toBe(true);

        allowCssImportHost("allowed.example");
        const withAllowed = await parseOnboardingHTML(
            `<style>@import url("https://allowed.example/ok.css");</style>`,
            char,
            { chatRef: ref },
        );
        expect(withAllowed).toContain("allowed.example");
    });

    it("returns empty output while safe boot CSS mode is enabled", async () => {
        const char = findCharacter("char-1")!;
        if (char.type !== "character") throw new Error("expected character");

        mockSafeMode.store.set(true);
        const rendered = await parseOnboardingHTML(template, char, { chatRef: ref });
        expect(rendered).toBe("");
    });
});
