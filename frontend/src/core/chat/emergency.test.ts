import { describe, expect, it } from "vitest";
import { hasEmergencyHint } from "./emergency";

describe("emergency hints", () => {
  it.each([
    "There is a fight going on outside",
    "लोगों में मारपीट हो रही है",
    "यहाँ झगड़ा चल रहा है",
    "yahan ladai ho rahi hai",
    "A live wire is sparking",
    "घर में आग लगी है",
  ])("recognizes a possible emergency: %s", (text) => {
    expect(hasEmergencyHint(text)).toBe(true);
  });

  it.each(["The streetlight has not worked for a week", "नाली की सफाई नहीं हुई", "The power is out", "No fire, just a broken streetlight", "A fire safety poster", "आग नहीं लगी है"])(
    "does not flag routine text: %s", (text) => expect(hasEmergencyHint(text)).toBe(false),
  );
});
