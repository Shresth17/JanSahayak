import { z } from "zod";

export const NormalizedErrorSchema = z.object({
  code: z.string(),
  message_key: z.string(),
  retry_after_s: z.number().int().nonnegative().optional(),
  field_errors: z.record(z.string(), z.string()).optional(),
});

export type NormalizedErrorPayload = z.infer<typeof NormalizedErrorSchema>;

export type AppErrorCode =
  | "AUTH_INVALID_CREDENTIALS"
  | "AUTH_RATE_LIMITED"
  | "AUTH_SESSION_EXPIRED"
  | "CSRF_ORIGIN_MISMATCH"
  | "DEMO_MODE_BLOCKED"
  | "INTERRUPT_ALREADY_RESOLVED"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "VALIDATION_ERROR"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "NETWORK_ERROR"
  | "SERVER_ERROR"
  | (string & {});

export class AppError extends Error {
  readonly status: number;
  readonly code: AppErrorCode;
  readonly messageKey: string;
  readonly retryAfterS?: number;
  readonly fieldErrors?: Record<string, string>;

  constructor(params: {
    status: number;
    code: AppErrorCode;
    messageKey: string;
    message?: string;
    retryAfterS?: number;
    fieldErrors?: Record<string, string>;
  }) {
    super(params.message ?? params.code);
    this.name = "AppError";
    this.status = params.status;
    this.code = params.code;
    this.messageKey = params.messageKey;
    this.retryAfterS = params.retryAfterS;
    this.fieldErrors = params.fieldErrors;
  }
}

export function defaultErrorMappingForStatus(status: number): {
  code: AppErrorCode;
  messageKey: string;
} {
  switch (status) {
    case 401:
      return { code: "AUTH_SESSION_EXPIRED", messageKey: "errors.authSessionExpired" };
    case 403:
      return { code: "FORBIDDEN", messageKey: "errors.forbidden" };
    case 404:
      return { code: "NOT_FOUND", messageKey: "errors.notFound" };
    case 409:
      return { code: "CONFLICT", messageKey: "errors.conflict" };
    case 413:
      return { code: "PAYLOAD_TOO_LARGE", messageKey: "errors.payloadTooLarge" };
    case 415:
      return { code: "UNSUPPORTED_MEDIA_TYPE", messageKey: "errors.unsupportedMediaType" };
    case 422:
      return { code: "VALIDATION_ERROR", messageKey: "errors.validation" };
    case 429:
      return { code: "RATE_LIMITED", messageKey: "errors.rateLimited" };
    case 503:
      return { code: "SERVER_ERROR", messageKey: "errors.serviceUnavailable" };
    default:
      return { code: "SERVER_ERROR", messageKey: "errors.server" };
  }
}

export function toNormalizedErrorPayload(err: unknown): NormalizedErrorPayload {
  if (err instanceof AppError) {
    return {
      code: err.code,
      message_key: err.messageKey,
      ...(err.retryAfterS !== undefined ? { retry_after_s: err.retryAfterS } : {}),
      ...(err.fieldErrors ? { field_errors: err.fieldErrors } : {}),
    };
  }
  return {
    code: "SERVER_ERROR",
    message_key: "errors.server",
  };
}

export async function parseApiErrorResponse(res: Response): Promise<AppError> {
  const fallback = defaultErrorMappingForStatus(res.status);
  const retryHeader = res.headers.get("Retry-After");
  const parsedRetryHeader = retryHeader ? Number.parseInt(retryHeader, 10) : Number.NaN;
  const headerRetryS = Number.isFinite(parsedRetryHeader) ? parsedRetryHeader : undefined;

  try {
    const raw: unknown = await res.json();
    const parsed = NormalizedErrorSchema.safeParse(raw);
    if (parsed.success) {
      return new AppError({
        status: res.status,
        code: parsed.data.code,
        messageKey: parsed.data.message_key,
        retryAfterS: parsed.data.retry_after_s ?? headerRetryS,
        fieldErrors: parsed.data.field_errors,
      });
    }
  } catch {
    // Non-JSON upstream error body; fall through to default mapping.
  }

  return new AppError({
    status: res.status,
    code: fallback.code,
    messageKey: fallback.messageKey,
    retryAfterS: headerRetryS,
  });
}
