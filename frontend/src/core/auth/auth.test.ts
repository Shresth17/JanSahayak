import { describe, expect, it, vi } from "vitest";
import { extractIndianMobileDigits, normalizeIndianPhoneToE164 } from "./phone";
import {
  getAuthProvider,
  registerAuthProvider,
  resolveAuthProviderForMethod,
} from "./registry";
import { PhoneLastFourFormatSchema } from "./schemas";
import { getPostLoginPath, sanitizeNextPath } from "./safeRedirect";
import { ensureDefaultAuthProvidersRegistered } from "./providers";
import { z } from "zod";

describe("phone normalizer", () => {
  it("strips spaces, +91, 91, and leading 0 into E.164", () => {
    expect(normalizeIndianPhoneToE164("98765 43210")).toBe("+919876543210");
    expect(normalizeIndianPhoneToE164("+91 98765-43210")).toBe("+919876543210");
    expect(normalizeIndianPhoneToE164("919876543210")).toBe("+919876543210");
    expect(normalizeIndianPhoneToE164("09876543210")).toBe("+919876543210");
  });

  it("rejects numbers not starting with 6-9 or wrong length", () => {
    expect(normalizeIndianPhoneToE164("5876543210")).toBeNull();
    expect(normalizeIndianPhoneToE164("98765432")).toBeNull();
    expect(extractIndianMobileDigits("09876543210")).toBe("9876543210");
  });
});

describe("PhoneLastFourFormatSchema (format-only)", () => {
  it("accepts a mismatched-but-well-formed code on the client", () => {
    const res = PhoneLastFourFormatSchema.safeParse({
      phone: "9876543210",
      accessCode: "9999",
      consent: true,
    });
    expect(res.success).toBe(true);
  });

  it("rejects invalid phone, non-4-digit code, or missing consent", () => {
    expect(
      PhoneLastFourFormatSchema.safeParse({
        phone: "12345",
        accessCode: "3210",
        consent: true,
      }).success,
    ).toBe(false);

    expect(
      PhoneLastFourFormatSchema.safeParse({
        phone: "9876543210",
        accessCode: "12",
        consent: true,
      }).success,
    ).toBe(false);

    expect(
      PhoneLastFourFormatSchema.safeParse({
        phone: "9876543210",
        accessCode: "3210",
        consent: false,
      }).success,
    ).toBe(false);
  });
});

describe("AuthProviderRegistry & step engine", () => {
  it("registers active PhoneLastFourProvider and disabled PhoneOtpProvider stub", () => {
    ensureDefaultAuthProvidersRegistered();
    expect(resolveAuthProviderForMethod("phone_last4").id).toBe("phone_last4");
    expect(getAuthProvider("phone_otp")).toBeUndefined();
  });

  it("supports multi-step transitions via next/carry", async () => {
    const submitStep2 = vi.fn(async () => ({
      done: { userId: "u1", isNewUser: false },
    }));
    registerAuthProvider(
      {
        id: "test_multi",
        labelKey: "test",
        steps: [
          {
            id: "step1",
            fields: [],
            schema: z.object({}),
            async submit() {
              return { next: "step2", carry: { challenge: "c1" } };
            },
          },
          {
            id: "step2",
            fields: [],
            schema: z.object({}),
            submit: submitStep2,
          },
        ],
        async refresh() {},
        async logout() {},
      },
      { enabled: true },
    );

    const provider = getAuthProvider("test_multi")!;
    const out1 = await provider.steps[0]!.submit({}, {});
    expect("next" in out1 && out1.next).toBe("step2");
    if ("next" in out1) {
      const out2 = await provider.steps[1]!.submit({}, out1.carry ?? {});
      expect("done" in out2 && out2.done.userId).toBe("u1");
    }
  });
});

describe("sanitizeNextPath", () => {
  it("only resumes a conversation link for a returning user", () => {
    const thread = "/c/conv_previous?tab=messages#latest";
    expect(getPostLoginPath(thread, true)).toBe("/");
    expect(getPostLoginPath(thread, false)).toBe(thread);
    expect(getPostLoginPath("/profile", true)).toBe("/profile");
    expect(getPostLoginPath("/onboarding?next=/c/conv_previous", true)).toBe("/");
    expect(getPostLoginPath("//elsewhere.example", false)).toBe("/");
  });
  it("blocks external or protocol-relative redirects", () => {
    expect(sanitizeNextPath("https://evil.com")).toBe("/");
    expect(sanitizeNextPath("//evil.com")).toBe("/");
    expect(sanitizeNextPath("/login?foo=1")).toBe("/");
    expect(sanitizeNextPath("/complaints/JS-123?tab=1")).toBe("/complaints/JS-123?tab=1");
  });
});
