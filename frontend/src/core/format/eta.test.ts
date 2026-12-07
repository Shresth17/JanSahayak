import { describe, expect, it } from "vitest";
import { formatEta } from "./eta";

describe("formatEta", () => {
  const mockTranslate = (key: string, values?: Record<string, string | number>) =>
    `${key}:${values?.count}`;

  it("formats hours without assuming days", () => {
    expect(formatEta({ value: 4, unit: "hours" }, mockTranslate)).toBe("eta.aboutHours:4");
  });

  it("formats days and rounds fractional values", () => {
    expect(formatEta({ value: 2.6, unit: "days" }, mockTranslate)).toBe("eta.aboutDays:3");
  });
});
