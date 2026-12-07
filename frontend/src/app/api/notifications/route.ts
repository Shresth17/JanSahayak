import { NextResponse, type NextRequest } from "next/server";
import { AppError } from "@/core/api/errors";
import { NotificationsListResponseSchema } from "@/core/api/schemas";
import { extractBackendContext, getBackendClient } from "@/server/backend";
import { runBffRoute } from "@/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const client = getBackendClient();
  const ctx = extractBackendContext(req);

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
      if (!client.listNotifications) {
        return { items: [], unread_count: 0 };
      }
      return client.listNotifications(at, ctx);
    },
    (data) => NextResponse.json(NotificationsListResponseSchema.parse(data)),
  );
}
