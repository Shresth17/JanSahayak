import { NextResponse, type NextRequest } from "next/server";
import { TicketsListResponseSchema } from "@/core/api/schemas";
import { extractBackendContext, getBackendClient } from "@/server/backend";
import { runBffRoute } from "@/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const client = getBackendClient();
  const ctx = extractBackendContext(req);
  const status = req.nextUrl.searchParams.get("status") ?? undefined;
  const cursor = req.nextUrl.searchParams.get("cursor") ?? undefined;

  return runBffRoute(
    req,
    (at) => client.listTickets(at, { status, cursor }, ctx),
    (data) => NextResponse.json(TicketsListResponseSchema.parse(data)),
  );
}
