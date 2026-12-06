import type { ZodType } from "zod";
import { AppError, parseApiErrorResponse } from "./errors";

type SessionExpiredListener = () => void;

let sessionExpiredListener: SessionExpiredListener | null = null;

export function setSessionExpiredListener(listener: SessionExpiredListener | null): void {
  sessionExpiredListener = listener;
}

export interface ApiFetchOptions extends Omit<RequestInit, "body"> {
  body?: BodyInit | Record<string, unknown>;
}

export async function apiFetch<T>(
  url: string,
  schema: ZodType<T>,
  options: ApiFetchOptions = {},
): Promise<T> {
  const { body, headers: inputHeaders, ...rest } = options;
  const headers = new Headers(inputHeaders);

  let serializedBody: BodyInit | undefined;
  if (body instanceof FormData || typeof body === "string" || body instanceof Blob) {
    serializedBody = body;
  } else if (body !== undefined) {
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    serializedBody = JSON.stringify(body);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...rest,
      headers,
      body: serializedBody,
      credentials: "same-origin",
    });
  } catch {
    throw new AppError({
      status: 0,
      code: "NETWORK_ERROR",
      messageKey: "errors.network",
    });
  }

  if (!response.ok) {
    const err = await parseApiErrorResponse(response);
    if (err.status === 401 && err.code === "AUTH_SESSION_EXPIRED" && sessionExpiredListener) {
      sessionExpiredListener();
    }
    throw err;
  }

  if (response.status === 204) {
    return schema.parse(undefined);
  }

  const raw: unknown = await response.json();
  return schema.parse(raw);
}
