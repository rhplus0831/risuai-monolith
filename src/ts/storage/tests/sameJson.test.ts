import { expect, it } from "vitest";
import { sameJson } from "../sameJson";

it("accepts identical text before parsing and rejects unequal lengths", () => {
    expect(sameJson("invalid", "invalid")).toBe(true);
    expect(sameJson("1", "1.0")).toBe(false);
});

it("compares equal-length JSON by value and rejects malformed input", () => {
    expect(sameJson('{"a":1,"b":2}', '{"b":2,"a":1}')).toBe(true);
    expect(sameJson("[1,2]", "[2,1]")).toBe(false);
    expect(sameJson("null", "oops")).toBe(false);
});
