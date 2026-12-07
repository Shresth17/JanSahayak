import { NextResponse, type NextRequest } from "next/server";
import { AppError } from "@/core/api/errors";
import { MePatchSchema, MeResponseSchema } from "@/core/api/schemas";
import { extractBackendContext, getBackendClient } from "@/server/backend";
import { clearSessionCookies, getRequestHost, runBffRoute } from "@/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const client = getBackendClient();
  const ctx = extractBackendContext(req);
  return runBffRoute(
    req,
    (at) => client.getMe(at, ctx),
    (me) => NextResponse.json(MeResponseSchema.parse(me)),
  );
}

export async function PATCH(req: NextRequest) {
  const client = getBackendClient();
  const ctx = extractBackendContext(req);
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    raw = null;
  }
  const parsed = MePatchSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { code: "VALIDATION_ERROR", message_key: "errors.validation" },
      { status: 422 },
    );
  }
  return runBffRoute(
    req,
    (at) => client.updateMe(at, parsed.data, ctx),
    (me) => NextResponse.json(MeResponseSchema.parse(me)),
  );
}

export async function DELETE(req: NextRequest) {
  const client = getBackendClient();
  const ctx = extractBackendContext(req);
  const host = getRequestHost(req);
  return runBffRoute(
    req,
    async (at) => {
      if (!at) {
        throw new AppError({
          status: 401,
          code: "AUTH_SESSION_EXPIRED",
          messageKey: "errors.authSessionExpired",
        });
      }
      await client.deleteMe(at, ctx);
      return { ok: true };
    },
    (result) => {
      const res = NextResponse.json(result);
      clearSessionCookies(res, host);
      return res;
    },
  );
}
