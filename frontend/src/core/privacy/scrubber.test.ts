import { describe, expect, it, vi } from "vitest";
import { createScrubbedTelemetry, detectPiiInDraft, scrubPii } from "./scrubber";

describe("privacy scrubber & draft PII nudge", () => {
  it("redacts phone, aadhaar, access_code, and message body fields", () => {
    const scrubbed = scrubPii({
      phone_e164: "+919876543210",
      access_code: "3210",
      text: "My aadhaar is 1234 5678 9012",
      nested: {
        note: "Call me at 9876543210 or check 123456789012",
      },
    }) as Record<string, unknown>;

    expect(scrubbed.phone_e164).toBe("[REDACTED]");
    expect(scrubbed.access_code).toBe("[REDACTED]");
    expect(scrubbed.text).toBe("[REDACTED]");
    expect((scrubbed.nested as Record<string, unknown>).note).toBe(
      "Call me at [REDACTED_PHONE] or check [REDACTED_ID]",
    );
  });

  it("detects phone-like and aadhaar-like numbers in draft text", () => {
    expect(detectPiiInDraft("Please fix street light near ward 4")).toEqual({
      hasPhoneLike: false,
      hasAadhaarLike: false,
    });
    expect(detectPiiInDraft("Call 9876543210")).toEqual({
      hasPhoneLike: true,
      hasAadhaarLike: false,
    });
    expect(detectPiiInDraft("ID 1234 5678 9012")).toEqual({
      hasPhoneLike: false,
      hasAadhaarLike: true,
    });
  });

  it("scrubs error messages passed to telemetry adapter", () => {
    const captureError = vi.fn();
    const telemetry = createScrubbedTelemetry({ track: vi.fn(), captureError });
    telemetry.captureError(new Error("Failed for 9876543210"), { access_code: "3210" });
    expect(captureError).toHaveBeenCalledWith(
      { name: "Error", message: "Failed for [REDACTED_PHONE]" },
      { access_code: "[REDACTED]" },
    );
  });
});
