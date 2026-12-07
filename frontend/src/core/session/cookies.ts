export const ACCESS_COOKIE_NAME = "js_at";
export const REFRESH_COOKIE_NAME = "js_rt";
export const OFFICIAL_COOKIE_NAME = "js_off_at";
export const ACCESS_COOKIE_MAX_AGE_S = 15 * 60;
export const REFRESH_COOKIE_MAX_AGE_S = 30 * 24 * 60 * 60;
export const OFFICIAL_COOKIE_MAX_AGE_S = 8 * 60 * 60;

export interface SessionCookieOptions {
  httpOnly: true;
  sameSite: "lax";
  path: "/";
  secure: boolean;
  maxAge: number;
}

export function isLocalhostOrigin(hostOrUrl?: string): boolean {
  if (!hostOrUrl) return false;
  const normalized = hostOrUrl.toLowerCase();
  return (
    normalized.startsWith("localhost") ||
    normalized.startsWith("127.0.0.1") ||
    normalized.startsWith("[::1]") ||
    normalized.includes("://localhost") ||
    normalized.includes("://127.0.0.1") ||
    normalized.includes("://[::1]")
  );
}

export function buildSessionCookieOptions(
  hostOrUrl: string | undefined,
  maxAge: number,
): SessionCookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: !isLocalhostOrigin(hostOrUrl),
    maxAge,
  };
}

/**
 * Coarse middleware gate rule: allow a protected route when EITHER session cookie
 * is present; never validates JWTs or redirects away from /login.
 */
export function isMiddlewareSessionAllowed(
  hasAccessCookie: boolean,
  hasRefreshCookie: boolean,
): boolean {
  return hasAccessCookie || hasRefreshCookie;
}
