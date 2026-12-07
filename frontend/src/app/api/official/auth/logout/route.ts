import { NextResponse, type NextRequest } from "next/server";
import { buildSessionCookieOptions, OFFICIAL_COOKIE_NAME } from "@/core/session/cookies";
import { verifySameOriginMutation } from "@/server/backend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const csrf = verifySameOriginMutation(req);
  if (csrf) return csrf;

  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? undefined;
  const res = NextResponse.json({ ok: true });
  res.cookies.set(OFFICIAL_COOKIE_NAME, "", buildSessionCookieOptions(host, 0));
  return res;
}
