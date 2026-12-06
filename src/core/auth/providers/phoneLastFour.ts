import { z } from "zod";
import { apiFetch } from "@/core/api/http";
import { LoginResponseSchema } from "@/core/api/schemas";
import { normalizeIndianPhoneToE164 } from "../phone";
import { registerAuthProvider, type AuthProvider } from "../registry";
import { PhoneLastFourFormatSchema } from "../schemas";

export const PhoneLastFourProvider: AuthProvider = {
  id: "phone_last4",
  labelKey: "auth.providers.phoneLast4.label",
  steps: [
    {
      id: "credentials",
      requiresConsent: true,
      submitLabelKey: "auth.common.submit",
      fields: [
        {
          name: "phone",
          kind: "phone_in",
          labelKey: "auth.providers.phoneLast4.phoneLabel",
          helpKey: "auth.providers.phoneLast4.phoneHelp",
          placeholderKey: "auth.providers.phoneLast4.phonePlaceholder",
          length: 10,
        },
        {
          name: "accessCode",
          kind: "numeric_code",
          labelKey: "auth.providers.phoneLast4.codeLabel",
          helpKey: "auth.providers.phoneLast4.codeHelp",
          length: 4,
          secret: true,
        },
      ],
      schema: PhoneLastFourFormatSchema,
      async submit(values, carry) {
        const parsed = PhoneLastFourFormatSchema.parse(values);
        const phoneE164 = normalizeIndianPhoneToE164(parsed.phone);
        if (!phoneE164) {
          throw new Error("auth.providers.phoneLast4.invalidPhone");
        }
        const consentVersion =
          typeof carry.consentVersion === "string" && carry.consentVersion.length > 0
            ? carry.consentVersion
            : "dpdp-v1.0";

        const res = await apiFetch("/api/auth/login", LoginResponseSchema, {
          method: "POST",
          body: {
            phone_e164: phoneE164,
            access_code: parsed.accessCode,
            consent_version: consentVersion,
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

export function registerPhoneLastFourProvider(enabled = true): void {
  registerAuthProvider(PhoneLastFourProvider, { enabled });
}
