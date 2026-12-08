import { NextResponse, type NextRequest } from "next/server";
import type { AuthTokenPair } from "@/core/api/backendClient";
import { AppError, toNormalizedErrorPayload } from "@/core/api/errors";
import { bffFetch, SessionExpiredError } from "@/core/session/bffFetch";
import {
  ACCESS_COOKIE_MAX_AGE_S,
  ACCESS_COOKIE_NAME,
  buildSessionCookieOptions,
  REFRESH_COOKIE_MAX_AGE_S,
  REFRESH_COOKIE_NAME,
} from "@/core/session/cookies";
import {
  checkDemoGuardResponse,
  errorJsonResponse,
  extractBackendContext,
  getBackendClient,
  verifySameOriginMutation,
} from "./backend";

export function getRequestHost(req: NextRequest): string | undefined {
  return req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? req.url;
}

export function setSessionCookies(
  res: NextResponse,
  hostOrUrl: string | undefined,
  tokens: AuthTokenPair,
): void {
  res.cookies.set(
    ACCESS_COOKIE_NAME,
    tokens.access_token,
    buildSessionCookieOptions(hostOrUrl, tokens.expires_in_s || ACCESS_COOKIE_MAX_AGE_S),
  );
  res.cookies.set(
    REFRESH_COOKIE_NAME,
    tokens.refresh_token,
    buildSessionCookieOptions(hostOrUrl, REFRESH_COOKIE_MAX_AGE_S),
  );
}

export function clearSessionCookies(res: NextResponse, hostOrUrl: string | undefined): void {
  res.cookies.set(ACCESS_COOKIE_NAME, "", buildSessionCookieOptions(hostOrUrl, 0));
  res.cookies.set(REFRESH_COOKIE_NAME, "", buildSessionCookieOptions(hostOrUrl, 0));
}

export async function runBffRoute<T>(
  req: NextRequest,
  runWithToken: (accessToken: string) => Promise<T>,
  toResponse: (data: T) => NextResponse,
): Promise<NextResponse> {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;

  const csrfBlocked = verifySameOriginMutation(req);
  if (csrfBlocked) return csrfBlocked;

  const host = getRequestHost(req);
  const accessToken = req.cookies.get(ACCESS_COOKIE_NAME)?.value;
  const refreshToken = req.cookies.get(REFRESH_COOKIE_NAME)?.value;
  const client = getBackendClient();
  const ctx = extractBackendContext(req);

  try {
    const outcome = await bffFetch({
      accessToken,
      refreshToken,
      refreshFn: (rt) => client.refresh(rt, ctx),
      runWithToken: async (token) => {
        try {
          return toResponse(await runWithToken(token));
        } catch (err) {
          if (err instanceof AppError && err.status === 401) throw err;
          // Resource errors also need the new cookies if this request rotated them.
          return errorJsonResponse(err);
        }
      },
    });

    const res = outcome.data;
    if (outcome.rotatedTokens) {
      setSessionCookies(res, host, outcome.rotatedTokens);
    }
    return res;
  } catch (err) {
    if (err instanceof SessionExpiredError) {
      const res = NextResponse.json(toNormalizedErrorPayload(err), { status: 401 });
      clearSessionCookies(res, host);
      return res;
    }
    return errorJsonResponse(err);
  }
}
