import { NextResponse, type NextRequest } from "next/server";
import { ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME } from "@/core/session/cookies";
import { takeRotatedTokensForLogout } from "@/core/session/bffFetch";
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
    const ctx = extractBackendContext(req);
    const rotated = await takeRotatedTokensForLogout(refreshToken);
    if (rotated) {
      await client.logout(rotated.refresh_token, ctx, { all, accessToken: rotated.access_token });
    }
    await client.logout(refreshToken, ctx, { all, accessToken });
  } catch {
    // Always clear cookies even if upstream revocation errored
  }

  const res = NextResponse.json({ ok: true });
  clearSessionCookies(res, getRequestHost(req));
  return res;
}
