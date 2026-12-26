import { expect, it } from "vitest";
import { hasher } from "./hash";

it("hashes only the given byte view as lowercase SHA-256 hex", async () => {
    const bytes = new TextEncoder().encode("_abc_").subarray(1, 4);
    expect(await hasher(bytes)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});
