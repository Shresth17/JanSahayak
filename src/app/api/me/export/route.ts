import { NextResponse, type NextRequest } from "next/server";
import { extractBackendContext, getBackendClient } from "@/server/backend";
import { runBffRoute } from "@/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const client = getBackendClient();
  const ctx = extractBackendContext(req);
  return runBffRoute(
    req,
    (at) => client.exportMe(at, ctx),
    (payload) => NextResponse.json(payload),
  );
}
