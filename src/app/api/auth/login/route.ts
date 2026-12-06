import { NextResponse, type NextRequest } from "next/server";
import { AppError } from "@/core/api/errors";
import { LoginRequestSchema, LoginResponseSchema } from "@/core/api/schemas";
import {
  checkDemoGuardResponse,
  errorJsonResponse,
  extractBackendContext,
  getBackendClient,
  verifySameOriginMutation,
} from "@/server/backend";
import { getRequestHost, setSessionCookies } from "@/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;

  const csrfBlocked = verifySameOriginMutation(req);
  if (csrfBlocked) return csrfBlocked;

  try {
    const raw: unknown = await req.json();
    const parsed = LoginRequestSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AppError({
        status: 422,
        code: "VALIDATION_ERROR",
        messageKey: "errors.validation",
      });
    }

    const client = getBackendClient();
    const result = await client.login(parsed.data, extractBackendContext(req));
    const body = LoginResponseSchema.parse({
      user_id: result.user_id,
      is_new_user: result.is_new_user,
    });

    const res = NextResponse.json(body, { status: 200 });
    setSessionCookies(res, getRequestHost(req), result.tokens);
    return res;
  } catch (err) {
    return errorJsonResponse(err);
  }
}
