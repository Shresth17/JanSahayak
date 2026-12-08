import { NextResponse, type NextRequest } from "next/server";
import { TicketDetailSchema } from "@/core/api/schemas";
import { extractBackendContext, getBackendClient } from "@/server/backend";
import { runBffRoute } from "@/server/session";

export const runtime = "nodejs";

export async function POST(req: NextRequest, context: { params: Promise<{ trackingId: string }> }) {
  const { trackingId } = await context.params;
  const client = getBackendClient();
  const ctx = extractBackendContext(req);
  return runBffRoute(
    req,
    (token) => client.closeTicket(token, trackingId, ctx),
    (data) => NextResponse.json(TicketDetailSchema.parse(data)),
  );
}
