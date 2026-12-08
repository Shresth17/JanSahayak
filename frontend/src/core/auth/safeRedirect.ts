/**
 * Validates post-login redirect target so open redirects to external origins
 * or protocol-relative URLs are impossible.
 */
export function sanitizeNextPath(rawNext: string | null | undefined): string {
  if (!rawNext) return "/";
  const trimmed = rawNext.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return "/";
  }
  try {
    const parsed = new URL(trimmed, "https://local.invalid");
    if (parsed.origin !== "https://local.invalid") {
      return "/";
    }
    if (parsed.pathname === "/login") {
      return "/";
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

export function getPostLoginPath(next: string | null, isNewUser: boolean): string {
  const safePath = sanitizeNextPath(next);
  const pathname = safePath.split(/[?#]/, 1)[0];
  if (pathname === "/onboarding" || (isNewUser && pathname?.startsWith("/c/"))) return "/";
  return safePath;
}
