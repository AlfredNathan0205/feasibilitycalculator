import { describe, expect, it } from "vitest";
import { resolveListedTier } from "./customer-tier.js";

describe("resolveListedTier", () => {
  it("uses an exact match", () => {
    expect(resolveListedTier("B", ["B", "C", "D", "A/T"])).toBe("B");
    expect(resolveListedTier("T", ["A", "B", "T"])).toBe("T");
  });
  it("maps A and T onto a merged A/T tier", () => {
    expect(resolveListedTier("T", ["B", "C", "D", "A/T"])).toBe("A/T");
    expect(resolveListedTier("A", ["B", "C", "D", "A/T"])).toBe("A/T");
  });
  it("returns null when there is no tier or no fit", () => {
    expect(resolveListedTier(null, ["B"])).toBeNull();
    expect(resolveListedTier("T", ["B", "C"])).toBeNull();
  });
});
