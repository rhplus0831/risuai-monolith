import type { CharacterOnboarding, OnboardingOption, OnboardingQuestion } from "./database.ts";
import { newId } from "./ids.ts";
import { isPlainObject } from "./valueKinds.ts";

export const onboardingVarNameAttr = "risu-change-var-name";
export const onboardingVarValueAttr = "risu-change-var-value";
export const onboardingVarModeAttr = "risu-change-var-mode";
export const onboardingActionAttr = "risu-onboarding-action";

export function createOnboarding(): CharacterOnboarding {
    return {
        enabled: true,
        mode: "form",
        title: "",
        description: "",
        questions: [],
        html: "",
        fullCustomHTML: false,
        floatingButton: false,
        floatingButtonHTML: "",
    };
}

export function createOnboardingQuestion(): OnboardingQuestion {
    return {
        id: newId(),
        title: "",
        description: "",
        type: "single",
        varName: "",
        required: false,
        options: [{ label: "", value: "" }],
    };
}

const isOptionalString = (value: unknown) => value === undefined || typeof value === "string";
const isOptionalBoolean = (value: unknown) => value === undefined || typeof value === "boolean";

function isValidOption(value: unknown): value is OnboardingOption {
    return isPlainObject(value) && typeof value.label === "string" && typeof value.value === "string";
}

function isValidQuestion(value: unknown): value is OnboardingQuestion {
    if (!isPlainObject(value)) return false;
    return (
        typeof value.id === "string" &&
        value.id !== "" &&
        typeof value.title === "string" &&
        isOptionalString(value.description) &&
        (value.type === "single" || value.type === "multiple" || value.type === "text") &&
        typeof value.varName === "string" &&
        isOptionalBoolean(value.required) &&
        isOptionalString(value.placeholder) &&
        Array.isArray(value.options) &&
        value.options.every(isValidOption)
    );
}

function isValidOnboardingRecord(value: unknown): value is CharacterOnboarding {
    if (!isPlainObject(value)) return false;
    if (
        typeof value.enabled !== "boolean" ||
        (value.mode !== "form" && value.mode !== "html") ||
        !isOptionalString(value.title) ||
        !isOptionalString(value.description) ||
        !isOptionalString(value.html) ||
        !isOptionalBoolean(value.fullCustomHTML) ||
        !isOptionalBoolean(value.floatingButton) ||
        !isOptionalString(value.floatingButtonHTML) ||
        !Array.isArray(value.questions)
    ) {
        return false;
    }
    const seenIds = new Set<string>();
    for (const question of value.questions) {
        if (!isValidQuestion(question) || seenIds.has(question.id)) {
            return false;
        }
        seenIds.add(question.id);
    }
    return true;
}

function coerceOnboarding(
    raw: unknown,
    makeQuestionId: (index: number, attempt: number) => string,
): CharacterOnboarding | undefined {
    if (!isPlainObject(raw)) {
        return undefined;
    }
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const questions = (Array.isArray(raw.questions) ? raw.questions : []).filter(isPlainObject);
    // Reserve existing caller-supplied IDs first so fallback IDs never collide with them.
    const reservedIds = new Set<string>();
    for (const q of questions) {
        const id = str(q.id);
        if (id) {
            reservedIds.add(id);
        }
    }
    const assignedIds = new Set<string>();
    const allocateId = (index: number): string => {
        for (let attempt = 0; ; attempt++) {
            const candidate = makeQuestionId(index, attempt);
            if (!assignedIds.has(candidate) && !reservedIds.has(candidate)) {
                assignedIds.add(candidate);
                return candidate;
            }
        }
    };
    return {
        enabled: raw.enabled === true,
        mode: raw.mode === "html" ? "html" : "form",
        title: str(raw.title),
        description: str(raw.description),
        html: str(raw.html),
        fullCustomHTML: raw.fullCustomHTML === true,
        floatingButton: raw.floatingButton === true,
        floatingButtonHTML: str(raw.floatingButtonHTML),
        questions: questions.map((q, index) => {
            const rawId = str(q.id);
            const id = rawId && !assignedIds.has(rawId) ? (assignedIds.add(rawId), rawId) : allocateId(index);
            return {
                id,
                title: str(q.title),
                description: str(q.description),
                type: q.type === "multiple" || q.type === "text" ? q.type : "single",
                varName: str(q.varName),
                required: q.required === true,
                placeholder: str(q.placeholder),
                options: (Array.isArray(q.options) ? q.options : [])
                    .filter(isPlainObject)
                    .map((o) => ({ label: str(o.label), value: str(o.value) })),
            };
        }),
    };
}

/**
 * Coerces onboarding data from an imported card or backup into a well-formed shape, or undefined.
 * Missing or duplicate question ids receive fresh unique UUIDs built on `crypto.getRandomValues` (`newId`).
 */
export function normalizeOnboarding(raw: unknown): CharacterOnboarding | undefined {
    return coerceOnboarding(raw, () => newId());
}

/**
 * Deterministic, reference-preserving normalizer for `normalizeCharacter` (`shared/characters.ts`).
 * Returns `raw` unchanged while it already has a valid `CharacterOnboarding` shape with unique
 * question ids so the save loop keeps object identity; repairs malformed fields and id collisions
 * deterministically, or returns `undefined` for non-object values.
 */
export function normalizeCharacterOnboardingRecord(raw: unknown): CharacterOnboarding | undefined {
    if (isValidOnboardingRecord(raw)) {
        return raw;
    }
    return coerceOnboarding(raw, (index, attempt) => (attempt === 0 ? `q-${index}` : `q-${index}-${attempt}`));
}
