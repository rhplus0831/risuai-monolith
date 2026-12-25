import pick from "lodash/pick";
import { expect, it } from "vitest";
import { languageEnglish } from "./en";
import { languageKorean } from "./ko";

// Where Korean lacks a text, the English one stands in the middle of a Korean page. These ask before something is deleted
// or overwritten, or say that a change, a save or a sign-in did not go through.
const texts = [
    "refusedData",
    "serverAuth",
    "characterTrash",
    "storagePage.chatHistory",
    "removeMessageChoice",
    "removeMessageOnly",
    "removeMessageSuffix",
    "pluginAllowLegacyUnsafeWrites",
    "pluginAllowLegacyUnsafeWritesHelp",
    "pluginAllowLegacyUnsafeWritesConfirm",
    "pluginUnsafeWriteBlocked",
    "auxSettingsSaveFailed",
];

/** The path of every text under `group`. */
const paths = (group: object, parent = ""): string[] =>
    Object.entries(group).flatMap(([name, text]) =>
        typeof text === "object" ? paths(text, `${parent}${name}.`) : [parent + name],
    );

it("asks before a loss and reports a failure in Korean", () => {
    expect(paths(pick(languageKorean, texts)).sort()).toEqual(paths(pick(languageEnglish, texts)).sort());
});
