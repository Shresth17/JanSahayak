const SENSITIVE_KEY_PATTERN =
  /phone|mobile|msisdn|aadhaar|aadhar|access_?code|otp|token|secret|password|authorization/i;
const BODY_KEY_PATTERN = /^(text|body|transcript|message|audio|images|image|file)$/i;

const E164_OR_PHONE_REGEX = /(?:\+?91[\s-]?)?[6-9]\d{9}\b/g;
const AADHAAR_REGEX = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g;

export function scrubStringPii(input: string): string {
  return input
    .replace(AADHAAR_REGEX, "[REDACTED_ID]")
    .replace(E164_OR_PHONE_REGEX, "[REDACTED_PHONE]");
}

export function scrubPii(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return scrubStringPii(value);
  }
  if (typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubPii(item, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key) || BODY_KEY_PATTERN.test(key)) {
      out[key] = "[REDACTED]";
    } else {
      out[key] = scrubPii(val, depth + 1);
    }
  }
  return out;
}

export interface DraftPiiHint {
  hasPhoneLike: boolean;
  hasAadhaarLike: boolean;
}

export function detectPiiInDraft(text: string): DraftPiiHint {
  const phoneRegex = /(?:\+?91[\s-]?)?[6-9]\d{9}\b/;
  const aadhaarRegex = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/;
  return {
    hasPhoneLike: phoneRegex.test(text),
    hasAadhaarLike: aadhaarRegex.test(text),
  };
}

export interface TelemetryAdapter {
  track(event: string, properties?: Record<string, unknown>): void;
  captureError(error: unknown, context?: Record<string, unknown>): void;
}

export const noopTelemetryAdapter: TelemetryAdapter = {
  track: () => {},
  captureError: () => {},
};

export function createScrubbedTelemetry(adapter: TelemetryAdapter): TelemetryAdapter {
  return {
    track(event, properties) {
      adapter.track(
        event,
        properties ? (scrubPii(properties) as Record<string, unknown>) : undefined,
      );
    },
    captureError(error, context) {
      const safeMessage = error instanceof Error ? scrubStringPii(error.message) : "Unknown error";
      const safeName = error instanceof Error ? error.name : "Error";
      adapter.captureError(
        { name: safeName, message: safeMessage },
        context ? (scrubPii(context) as Record<string, unknown>) : undefined,
      );
    },
  };
}

let activeTelemetry: TelemetryAdapter = createScrubbedTelemetry(noopTelemetryAdapter);

export function registerTelemetryAdapter(adapter: TelemetryAdapter): void {
  activeTelemetry = createScrubbedTelemetry(adapter);
}

export function getTelemetry(): TelemetryAdapter {
  return activeTelemetry;
}
