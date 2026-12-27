import type { DeepReadonly } from "../../shared/readonly.ts";
import {
    createOnboarding,
    createOnboardingQuestion,
    normalizeOnboarding,
    onboardingActionAttr,
    onboardingVarModeAttr,
    onboardingVarNameAttr,
    onboardingVarValueAttr,
} from "../../shared/onboarding.ts";
import type { AnyClientCharacter } from "./storage/characterStore.svelte";
import type { character, CharacterOnboarding, Chat, groupChat, OnboardingQuestion } from "./storage/database.svelte";
import { getChatVar, getChatVarOf, setChatVarOf } from "./parser/chatVar.svelte";
import { type ChatRef, setChatMeta } from "./storage/chatStore.svelte";

export {
    createOnboarding,
    createOnboardingQuestion,
    normalizeOnboarding,
    onboardingActionAttr,
    onboardingVarModeAttr,
    onboardingVarNameAttr,
    onboardingVarValueAttr,
};

/** The character's onboarding, or null when it is disabled, a group, or has nothing to show. */
export function getActiveOnboarding(
    char: DeepReadonly<character | groupChat | AnyClientCharacter> | undefined,
): DeepReadonly<CharacterOnboarding> | null {
    if (!char || char.type === "group") {
        return null;
    }
    const onboarding = char.onboarding;
    if (!onboarding?.enabled) {
        return null;
    }
    if (onboarding.mode === "html") {
        return onboarding.html?.trim() ? onboarding : null;
    }
    return onboarding.questions?.length > 0 ? onboarding : null;
}

export function isOnboardingPending(
    char: DeepReadonly<character | groupChat | AnyClientCharacter> | undefined,
    chat: DeepReadonly<Chat> | undefined,
): boolean {
    return !!chat && !chat.onboardingDone && getActiveOnboarding(char) !== null;
}

/** Reads the current value of a chat variable, or undefined when it is unset. */
export function readOnboardingVar(varName: string, ref?: ChatRef | null): string | undefined {
    const value = ref ? getChatVarOf(ref, varName) : getChatVar(varName);
    return value === "null" ? undefined : value;
}

/** Multiple-choice answers are stored as a JSON array, the same format CBS array functions use. */
export function parseMultipleValue(value: string | undefined): string[] {
    if (!value) {
        return [];
    }
    try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) {
            return parsed.map((v) => String(v));
        }
    } catch {}
    return [value];
}

export function stringifyMultipleValue(values: string[]): string {
    return JSON.stringify(values);
}

export function toggleMultipleValue(current: string | undefined, value: string): string {
    const values = parseMultipleValue(current);
    const index = values.indexOf(value);
    if (index === -1) {
        values.push(value);
    } else {
        values.splice(index, 1);
    }
    return stringifyMultipleValue(values);
}

export function getOptionValue(option: { label: string; value: string }): string {
    return option.value !== "" ? option.value : option.label;
}

export function getOnboardingAnswer(answers: Record<string, string>, varName: string): string | undefined {
    return Object.hasOwn(answers, varName) ? answers[varName] : undefined;
}

export function readFormAnswers(
    questions: readonly DeepReadonly<OnboardingQuestion>[],
    ref?: ChatRef | null,
): Record<string, string> {
    const answers: Record<string, string> = Object.create(null);
    for (const question of questions) {
        if (!question.varName) {
            continue;
        }
        const value = readOnboardingVar(question.varName, ref);
        if (value !== undefined) {
            answers[question.varName] = value;
        }
    }
    return answers;
}

export function isQuestionAnswered(
    question: DeepReadonly<OnboardingQuestion>,
    answers: Record<string, string>,
): boolean {
    const value = getOnboardingAnswer(answers, question.varName);
    if (question.type === "multiple") {
        return parseMultipleValue(value).length > 0;
    }
    return !!value && value.trim() !== "";
}

/** Marks the chat's onboarding as completed or skipped through `chatStore`. */
export function markOnboardingDone(ref: ChatRef): void {
    setChatMeta(ref, { onboardingDone: true });
}

/** Writes the answers to the chat's variables and marks its onboarding as done through `chatStore`. */
export function applyOnboardingAnswers(ref: ChatRef, answers: Record<string, string>): void {
    for (const [varName, value] of Object.entries(answers)) {
        if (varName) {
            setChatVarOf(ref, varName, value);
        }
    }
    markOnboardingDone(ref);
}
