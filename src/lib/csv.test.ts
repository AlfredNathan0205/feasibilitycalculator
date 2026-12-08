import { describe, expect, it } from "vitest";
import { csvEscape } from "./csv.js";

describe("csvEscape", () => {
  it("quotes commas, quotes and newlines", () => {
    expect(csvEscape('a,"b"')).toBe('"a,""b"""');
    expect(csvEscape("a\nb")).toBe('"a\nb"');
  });
  it("neutralises text a spreadsheet would run as a formula", () => {
    expect(csvEscape('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvEscape("+1+1")).toBe("'+1+1");
    expect(csvEscape("-2+3")).toBe("'-2+3");
    expect(csvEscape("@SUM(A1)")).toBe("'@SUM(A1)");
  });
  it("leaves numbers, dates, blanks and ordinary text alone", () => {
    expect(csvEscape(-5)).toBe("-5");
    expect(csvEscape(12.5)).toBe("12.5");
    expect(csvEscape(new Date("2026-12-01T00:00:00Z"))).toBe("2026-12-01T00:00:00.000Z");
    expect(csvEscape(null)).toBe("");
    expect(csvEscape("ALDI")).toBe("ALDI");
  });
});
