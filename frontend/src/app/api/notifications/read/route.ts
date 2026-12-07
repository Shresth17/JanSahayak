import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { AppError } from "@/core/api/errors";
import { NotificationsListResponseSchema } from "@/core/api/schemas";
import { extractBackendContext, getBackendClient } from "@/server/backend";
import { runBffRoute } from "@/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ReadBodySchema = z.object({
  notificationId: z.string().optional(),
  conversationId: z.string().optional(),
  all: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  const client = getBackendClient();
  const ctx = extractBackendContext(req);
  const json = await req.json().catch(() => ({}));
  const parsed = ReadBodySchema.parse(json);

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
      if (!client.markNotificationsRead) {
        return { items: [], unread_count: 0 };
      }
      return client.markNotificationsRead(at, parsed, ctx);
    },
    (data) => NextResponse.json(NotificationsListResponseSchema.parse(data)),
  );
}
