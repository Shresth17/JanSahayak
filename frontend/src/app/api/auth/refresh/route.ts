import { NextResponse, type NextRequest } from "next/server";
import { toNormalizedErrorPayload } from "@/core/api/errors";
import { singleFlightRefresh, SessionExpiredError } from "@/core/session/bffFetch";
import { REFRESH_COOKIE_NAME } from "@/core/session/cookies";
import {
  checkDemoGuardResponse,
  extractBackendContext,
  getBackendClient,
  verifySameOriginMutation,
} from "@/server/backend";
import { clearSessionCookies, getRequestHost, setSessionCookies } from "@/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;

  const csrfBlocked = verifySameOriginMutation(req);
  if (csrfBlocked) return csrfBlocked;

  const host = getRequestHost(req);
  const refreshToken = req.cookies.get(REFRESH_COOKIE_NAME)?.value;
  if (!refreshToken) {
    const expired = new SessionExpiredError();
    const res = NextResponse.json(toNormalizedErrorPayload(expired), { status: 401 });
    clearSessionCookies(res, host);
    return res;
  }

  try {
    const client = getBackendClient();
    const ctx = extractBackendContext(req);
    const tokens = await singleFlightRefresh(refreshToken, (rt) => client.refresh(rt, ctx));
    const res = NextResponse.json({ ok: true });
    setSessionCookies(res, host, tokens);
    return res;
  } catch {
    const expired = new SessionExpiredError();
    const res = NextResponse.json(toNormalizedErrorPayload(expired), { status: 401 });
    clearSessionCookies(res, host);
    return res;
  }
}
