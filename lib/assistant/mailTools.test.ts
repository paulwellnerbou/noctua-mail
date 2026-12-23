import { describe, expect, test } from "bun:test";
import { parseDateBound } from "./mailTools";

describe("parseDateBound", () => {
  test("reads a day as midnight in the user's time zone", () => {
    expect(parseDateBound("2026-07-01", "Europe/Berlin")).toBe(Date.parse("2026-06-30T22:00:00Z"));
    expect(parseDateBound("2026-12-01", "Europe/Berlin")).toBe(Date.parse("2026-11-30T23:00:00Z"));
    expect(parseDateBound("2026-12-01", "UTC")).toBe(Date.parse("2026-12-01T00:00:00Z"));
  });

  test("keeps a full time as it is", () => {
    expect(parseDateBound("2026-12-01T08:00:00+01:00", "America/New_York")).toBe(
      Date.parse("2026-12-01T07:00:00Z")
    );
  });

  test("rejects anything else", () => {
    expect(parseDateBound(undefined, "UTC")).toBeUndefined();
    expect(() => parseDateBound("last week", "UTC")).toThrow("not a valid date");
  });
});
