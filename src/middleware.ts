import { NextResponse, type NextRequest } from "next/server";
import { sanitizeNextPath } from "@/core/auth/safeRedirect";
import {
  ACCESS_COOKIE_NAME,
  isMiddlewareSessionAllowed,
  REFRESH_COOKIE_NAME,
} from "@/core/session/cookies";

const PROTECTED_PREFIXES = ["/", "/c", "/onboarding", "/complaints", "/profile"];

function isProtectedPath(pathname: string): boolean {
  if (pathname === "/") return true;
  return PROTECTED_PREFIXES.some(
    (prefix) => prefix !== "/" && (pathname === prefix || pathname.startsWith(`${prefix}/`)),
  );
}

export function middleware(req: NextRequest): NextResponse {
  const { pathname, search } = req.nextUrl;

  // Never redirect away from /login, /legal, or /api routes
  if (
    pathname.startsWith("/login") ||
    pathname.startsWith("/legal") ||
    pathname.startsWith("/api") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/icons") ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/favicon.ico"
  ) {
    return NextResponse.next();
  }

  if (!isProtectedPath(pathname)) {
    return NextResponse.next();
  }

  const hasAccess = req.cookies.has(ACCESS_COOKIE_NAME);
  const hasRefresh = req.cookies.has(REFRESH_COOKIE_NAME);

  if (isMiddlewareSessionAllowed(hasAccess, hasRefresh)) {
    return NextResponse.next();
  }

  const nextSafe = sanitizeNextPath(`${pathname}${search}`);
  const loginUrl = req.nextUrl.clone();
  loginUrl.pathname = "/login";
  loginUrl.search = nextSafe && nextSafe !== "/" ? `?next=${encodeURIComponent(nextSafe)}` : "";
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
