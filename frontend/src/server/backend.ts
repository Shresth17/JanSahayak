import { ZodError } from "zod";
import type { BackendClient, BackendRequestContext } from "@/core/api/backendClient";
import { AppError, toNormalizedErrorPayload } from "@/core/api/errors";
import { evaluateDemoGuard } from "@/core/config/env";
import { NextResponse, type NextRequest } from "next/server";
import { AgentBackendClient } from "./agentBackendClient";
import { HttpBackendClient } from "./httpBackendClient";
import { InMemoryBackendClient } from "./mock/InMemoryBackendClient";

const mockClient = new InMemoryBackendClient();

export function getBackendClient(): BackendClient {
  const guard = evaluateDemoGuard();
  if (guard.backendMode === "http") {
    if (!guard.apiBaseUrl) {
      throw new AppError({
        status: 503,
        code: "SERVER_ERROR",
        messageKey: "errors.serviceUnavailable",
        message: "API_BASE_URL must be configured when BACKEND_MODE=http",
      });
    }
    return new HttpBackendClient(guard.apiBaseUrl);
  }
  if (guard.backendMode === "agent") {
    if (!guard.apiBaseUrl) {
      throw new AppError({
        status: 503,
        code: "SERVER_ERROR",
        messageKey: "errors.serviceUnavailable",
        message: "API_BASE_URL must be configured when BACKEND_MODE=agent",
      });
    }
    return new AgentBackendClient(guard.apiBaseUrl);
  }
  return mockClient;
}

export function extractBackendContext(req: NextRequest): BackendRequestContext {
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip") ??
    "127.0.0.1";
  return {
    clientIp: ip,
    locale: req.cookies.get("js_locale")?.value ?? req.headers.get("accept-language")?.slice(0, 2),
    mockScenario: req.headers.get("x-mock-scenario") ?? undefined,
    mockCartridge:
      req.headers.get("x-mock-cartridge") ?? req.cookies.get("js_mock_cartridge")?.value,
    idempotencyKey: req.headers.get("idempotency-key") ?? undefined,
    lastEventId: req.headers.get("last-event-id") ?? undefined,
    includeTraces: process.env.NEXT_PUBLIC_ENABLE_INSPECTOR === "true",
    signal: req.signal,
  };
}

export function checkDemoGuardResponse(): NextResponse | null {
  const guard = evaluateDemoGuard();
  if (!guard.isBlockedInProd) return null;
  const err = new AppError({
    status: 503,
    code: "DEMO_MODE_BLOCKED",
    messageKey: "errors.demoModeBlocked",
  });
  return NextResponse.json(toNormalizedErrorPayload(err), { status: 503 });
}

export function verifySameOriginMutation(req: NextRequest): NextResponse | null {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return null;
  }
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const origin = req.headers.get("origin");
  if (!origin || !host) {
    return null;
  }
  try {
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.host !== host) {
      const err = new AppError({
        status: 403,
        code: "CSRF_ORIGIN_MISMATCH",
        messageKey: "errors.forbidden",
      });
      return NextResponse.json(toNormalizedErrorPayload(err), { status: 403 });
    }
  } catch {
    const err = new AppError({
      status: 403,
      code: "CSRF_ORIGIN_MISMATCH",
      messageKey: "errors.forbidden",
    });
    return NextResponse.json(toNormalizedErrorPayload(err), { status: 403 });
  }
  return null;
}

export function errorJsonResponse(err: unknown): NextResponse {
  if (err instanceof AppError) {
    const headers: Record<string, string> = {};
    if (err.retryAfterS !== undefined) {
      headers["Retry-After"] = String(err.retryAfterS);
    }
    return NextResponse.json(toNormalizedErrorPayload(err), {
      status: err.status,
      headers,
    });
  }
  if (err instanceof ZodError) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of err.issues) {
      const key = issue.path.length > 0 ? issue.path.join(".") : "body";
      if (!fieldErrors[key]) {
        fieldErrors[key] = issue.message;
      }
    }
    const validationErr = new AppError({
      status: 422,
      code: "VALIDATION_ERROR",
      messageKey: "errors.validation",
      message: err.issues[0]?.message ?? "Validation error",
      fieldErrors,
    });
    return NextResponse.json(toNormalizedErrorPayload(validationErr), { status: 422 });
  }
  return NextResponse.json(toNormalizedErrorPayload(err), { status: 500 });
}
