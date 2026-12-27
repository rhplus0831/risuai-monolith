import { describe, expect, it } from "vitest";
import {
    getHotkeyModifierLabels,
    hasAnyHotkeyModifier,
    hotkeyModifiersMatch,
    isPrimaryHotkeyModifierPressed,
} from "./hotkeyModifiers";

const ctrlOnly = { ctrl: true, alt: false, shift: false };

describe("hotkeyModifiers", () => {
    it("maps stored ctrl bindings to Command on macOS unless legacy ctrl mode is enabled", () => {
        const cmd = { ctrlKey: false, metaKey: true, altKey: false, shiftKey: false };
        const ctrl = { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false };

        expect(isPrimaryHotkeyModifierPressed(cmd, { macOS: true })).toBe(true);
        expect(isPrimaryHotkeyModifierPressed(ctrl, { macOS: true })).toBe(false);
        expect(hasAnyHotkeyModifier(cmd, { macOS: true })).toBe(true);
        expect(hasAnyHotkeyModifier(ctrl, { macOS: true })).toBe(false);
        expect(hotkeyModifiersMatch(ctrlOnly, cmd, { macOS: true })).toBe(true);
        expect(hotkeyModifiersMatch(ctrlOnly, ctrl, { macOS: true })).toBe(false);

        const legacy = { macOS: true, useLegacyMacOSCtrlHotkeys: true };
        expect(isPrimaryHotkeyModifierPressed(cmd, legacy)).toBe(false);
        expect(isPrimaryHotkeyModifierPressed(ctrl, legacy)).toBe(true);
        expect(hasAnyHotkeyModifier(cmd, legacy)).toBe(false);
        expect(hasAnyHotkeyModifier(ctrl, legacy)).toBe(true);
        expect(hotkeyModifiersMatch(ctrlOnly, cmd, legacy)).toBe(false);
        expect(hotkeyModifiersMatch(ctrlOnly, ctrl, legacy)).toBe(true);
    });

    it("ignores meta as a primary modifier on non-macOS platforms", () => {
        const cmd = { ctrlKey: false, metaKey: true, altKey: false, shiftKey: false };
        const ctrl = { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false };

        expect(isPrimaryHotkeyModifierPressed(ctrl, { macOS: false })).toBe(true);
        expect(isPrimaryHotkeyModifierPressed(cmd, { macOS: false })).toBe(false);
        expect(hotkeyModifiersMatch(ctrlOnly, ctrl, { macOS: false })).toBe(true);
        expect(hotkeyModifiersMatch(ctrlOnly, cmd, { macOS: false })).toBe(false);
    });

    it("returns Command/Option labels on macOS, Control/Option in legacy mode, and Ctrl/Alt elsewhere", () => {
        expect(getHotkeyModifierLabels({ macOS: true })).toEqual({
            ctrl: "⌘",
            ctrlName: "Command",
            shift: "Shift",
            alt: "⌥",
            altName: "Option",
        });
        expect(getHotkeyModifierLabels({ macOS: true, useLegacyMacOSCtrlHotkeys: true })).toEqual({
            ctrl: "Ctrl",
            ctrlName: "Control",
            shift: "Shift",
            alt: "⌥",
            altName: "Option",
        });
        expect(getHotkeyModifierLabels({ macOS: false })).toEqual({
            ctrl: "Ctrl",
            ctrlName: "Ctrl",
            shift: "Shift",
            alt: "Alt",
            altName: "Alt",
        });
    });
});
