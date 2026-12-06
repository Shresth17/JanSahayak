/**
 * Extracts raw Indian 10-digit mobile digits from user input by stripping
 * spaces, punctuation, leading +91/91, or leading 0.
 */
export function extractIndianMobileDigits(raw: string): string {
  const digitsOnly = raw.replace(/\D/g, "");
  if (digitsOnly.length === 12 && digitsOnly.startsWith("91")) {
    return digitsOnly.slice(2);
  }
  if (digitsOnly.length === 11 && digitsOnly.startsWith("0")) {
    return digitsOnly.slice(1);
  }
  return digitsOnly;
}

export function isValidIndianMobileDigits(digits: string): boolean {
  return /^[6-9]\d{9}$/.test(digits);
}

/**
 * Pure Indian mobile normalizer returning E.164 (+91XXXXXXXXXX) or null if invalid.
 */
export function normalizeIndianPhoneToE164(raw: string): string | null {
  const digits = extractIndianMobileDigits(raw);
  if (!isValidIndianMobileDigits(digits)) {
    return null;
  }
  return `+91${digits}`;
}
