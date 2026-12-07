import { NextResponse, type NextRequest } from "next/server";
import {
  buildSessionCookieOptions,
  OFFICIAL_COOKIE_MAX_AGE_S,
  OFFICIAL_COOKIE_NAME,
} from "@/core/session/cookies";
import {
  checkDemoGuardResponse,
  errorJsonResponse,
  extractBackendContext,
  verifySameOriginMutation,
} from "@/server/backend";
import { authenticateOfficialLogin, OfficialLoginRequestSchema } from "@/server/officialAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;
  const csrf = verifySameOriginMutation(req);
  if (csrf) return csrf;

  try {
    const raw = await req.json();
    const parsed = OfficialLoginRequestSchema.parse(raw);
    const ctx = extractBackendContext(req);
    const { token, session } = authenticateOfficialLogin(parsed, ctx.clientIp ?? "127.0.0.1");

    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? undefined;
    const res = NextResponse.json({
      operator_id: session.operator_id,
      department: session.department,
      role: session.role,
    });
    res.cookies.set(
      OFFICIAL_COOKIE_NAME,
      token,
      buildSessionCookieOptions(host, OFFICIAL_COOKIE_MAX_AGE_S),
    );
    return res;
  } catch (err) {
    return errorJsonResponse(err);
  }
}
