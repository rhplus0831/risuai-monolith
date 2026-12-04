import { vi } from "vitest";
import type { ModuleMockOverrides } from "./mockOverrides";

type CatalogActions = Pick<
    typeof import("../characters"),
    | "addCharacter"
    | "changeChar"
    | "duplicateCharacter"
    | "getCharImage"
    | "removeChar"
    | "restoreChar"
    | "toggleCharacterFavorite"
>;

export function createCharacterCatalogMock(overrides: ModuleMockOverrides<CatalogActions> = {}) {
    const defaults = {
        addCharacter: vi.fn(async () => {}),
        changeChar: vi.fn(async () => {}),
        duplicateCharacter: vi.fn(async () => null),
        getCharImage: vi.fn(async () => ""),
        removeChar: vi.fn(async () => {}),
        restoreChar: vi.fn(async () => {}),
        toggleCharacterFavorite: vi.fn(() => false),
    } satisfies CatalogActions;
    return { ...defaults, ...overrides };
}
