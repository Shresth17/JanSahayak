import { z } from "zod";
import { apiFetch } from "@/core/api/http";
import { LoginResponseSchema } from "@/core/api/schemas";
import { normalizeIndianPhoneToE164 } from "../phone";
import { registerAuthProvider, type AuthProvider } from "../registry";
import { PhoneOtpRequestSchema, PhoneOtpVerifySchema } from "../schemas";

/**
 * Disabled P2/non-demo AuthProvider stub illustrating multi-step OTP login
 * ("request" -> "verify") using the exact same AuthForm UI engine with zero page edits.
 */
export const PhoneOtpProvider: AuthProvider = {
  id: "phone_otp",
  labelKey: "auth.providers.phoneOtp.label",
  steps: [
    {
      id: "request",
      requiresConsent: true,
      submitLabelKey: "auth.providers.phoneOtp.requestOtp",
      fields: [
        {
          name: "phone",
          kind: "phone_in",
          labelKey: "auth.providers.phoneOtp.phoneLabel",
          helpKey: "auth.providers.phoneLast4.phoneHelp",
          placeholderKey: "auth.providers.phoneLast4.phonePlaceholder",
          length: 10,
        },
      ],
      schema: PhoneOtpRequestSchema,
      async submit(values, carry) {
        const parsed = PhoneOtpRequestSchema.parse(values);
        const phoneE164 = normalizeIndianPhoneToE164(parsed.phone);
        if (!phoneE164) {
          throw new Error("auth.providers.phoneLast4.invalidPhone");
        }
        const challenge = await apiFetch(
          "/api/auth/otp/request",
          z.object({ challenge_id: z.string() }),
          {
            method: "POST",
            body: {
              phone_e164: phoneE164,
              consent_version: String(carry.consentVersion ?? "dpdp-v1.0"),
            },
          },
        );
        return {
          next: "verify",
          carry: {
            ...carry,
            phone_e164: phoneE164,
            challenge_id: challenge.challenge_id,
          },
        };
      },
    },
    {
      id: "verify",
      requiresConsent: false,
      submitLabelKey: "auth.common.submit",
      fields: [
        {
          name: "otp",
          kind: "numeric_code",
          labelKey: "auth.providers.phoneOtp.otpLabel",
          helpKey: "auth.providers.phoneOtp.otpHelp",
          length: 6,
          secret: false,
        },
      ],
      schema: PhoneOtpVerifySchema,
      async submit(values, carry) {
        const parsed = PhoneOtpVerifySchema.parse(values);
        const res = await apiFetch("/api/auth/otp/verify", LoginResponseSchema, {
          method: "POST",
          body: {
            phone_e164: String(carry.phone_e164 ?? ""),
            challenge_id: String(carry.challenge_id ?? ""),
            otp: parsed.otp,
          },
        });
        return {
          done: {
            userId: res.user_id,
            isNewUser: res.is_new_user,
          },
        };
      },
    },
  ],
  async refresh() {
    await apiFetch("/api/auth/refresh", z.object({ ok: z.boolean() }), {
      method: "POST",
    });
  },
  async logout() {
    await apiFetch("/api/auth/logout", z.object({ ok: z.boolean() }), {
      method: "POST",
    });
  },
};

export function registerPhoneOtpProviderStub(enabled = false): void {
  registerAuthProvider(PhoneOtpProvider, { enabled });
}
