import { NextResponse, type NextRequest } from "next/server";
import { sanitizeNextPath } from "@/core/auth/safeRedirect";
import {
  ACCESS_COOKIE_NAME,
  isMiddlewareSessionAllowed,
  OFFICIAL_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
} from "@/core/session/cookies";

const PROTECTED_PREFIXES = ["/", "/c", "/onboarding", "/complaints", "/profile"];

function isProtectedPath(pathname: string): boolean {
  if (pathname === "/") return true;
  return PROTECTED_PREFIXES.some(
    (prefix) => prefix !== "/" && (pathname === prefix || pathname.startsWith(`${prefix}/`)),
  );
}

function isOfficialProtectedPath(pathname: string): boolean {
  if (pathname === "/official/login" || pathname.startsWith("/official/login/")) {
    return false;
  }
  return (
    pathname === "/official" ||
    pathname.startsWith("/official/") ||
    pathname === "/dm" ||
    pathname.startsWith("/dm/")
  );
}

export function middleware(req: NextRequest): NextResponse {
  const { pathname, search } = req.nextUrl;

  // Never redirect away from /login, /official/login, /legal, or /api routes
  if (
    pathname.startsWith("/login") ||
    pathname.startsWith("/official/login") ||
    pathname.startsWith("/legal") ||
    pathname.startsWith("/api") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/icons") ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/favicon.ico"
  ) {
    return NextResponse.next();
  }

  if (isOfficialProtectedPath(pathname)) {
    if (req.cookies.has(OFFICIAL_COOKIE_NAME)) {
      return NextResponse.next();
    }
    const officialLoginUrl = req.nextUrl.clone();
    officialLoginUrl.pathname = "/official/login";
    if (pathname === "/dm" || pathname.startsWith("/dm/")) {
      officialLoginUrl.search = "?portal=dm";
    } else if (pathname.startsWith("/official/")) {
      const desk = pathname.slice("/official/".length).split("/")[0];
      officialLoginUrl.search = desk ? `?portal=${encodeURIComponent(desk)}` : "";
    } else {
      officialLoginUrl.search = "";
    }
    return NextResponse.redirect(officialLoginUrl);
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
