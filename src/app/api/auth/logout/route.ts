import { NextResponse, type NextRequest } from "next/server";
import { ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME } from "@/core/session/cookies";
import {
  checkDemoGuardResponse,
  extractBackendContext,
  getBackendClient,
  verifySameOriginMutation,
} from "@/server/backend";
import { clearSessionCookies, getRequestHost } from "@/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;

  const csrfBlocked = verifySameOriginMutation(req);
  if (csrfBlocked) return csrfBlocked;

  const all = req.nextUrl.searchParams.get("all") === "true";
  const accessToken = req.cookies.get(ACCESS_COOKIE_NAME)?.value;
  const refreshToken = req.cookies.get(REFRESH_COOKIE_NAME)?.value;

  try {
    const client = getBackendClient();
    await client.logout(refreshToken, extractBackendContext(req), {
      all,
      accessToken,
    });
  } catch {
    // Always clear cookies even if upstream revocation errored
  }

  const res = NextResponse.json({ ok: true });
  clearSessionCookies(res, getRequestHost(req));
  return res;
}
