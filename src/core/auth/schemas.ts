import { z } from "zod";
import { extractIndianMobileDigits, isValidIndianMobileDigits } from "./phone";

/**
 * Client-side FORMAT-ONLY validation for Phone + Last 4 access mode.
 * Intentionally does NOT compare accessCode to the phone's last 4 digits,
 * ensuring mismatched credentials can be submitted to test server 401/429 handling.
 */
export const PhoneLastFourFormatSchema = z.object({
  phone: z
    .string()
    .refine(
      (val) => isValidIndianMobileDigits(extractIndianMobileDigits(val)),
      "auth.providers.phoneLast4.invalidPhone",
    ),
  accessCode: z
    .string()
    .regex(/^\d{4}$/, "auth.providers.phoneLast4.invalidCode"),
  consent: z.literal(true, {
    error: "auth.providers.phoneLast4.invalidConsent",
  }),
});

export type PhoneLastFourFormValues = z.infer<typeof PhoneLastFourFormatSchema>;

export const PhoneOtpRequestSchema = z.object({
  phone: z
    .string()
    .refine(
      (val) => isValidIndianMobileDigits(extractIndianMobileDigits(val)),
      "auth.providers.phoneLast4.invalidPhone",
    ),
  consent: z.literal(true, {
    error: "auth.providers.phoneLast4.invalidConsent",
  }),
});

export const PhoneOtpVerifySchema = z.object({
  otp: z.string().regex(/^\d{6}$/, "auth.providers.phoneOtp.otpHelp"),
});
