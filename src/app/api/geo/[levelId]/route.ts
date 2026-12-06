import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { GeoOptionSchema } from "@/core/api/schemas";
import {
  checkDemoGuardResponse,
  errorJsonResponse,
  extractBackendContext,
  getBackendClient,
} from "@/server/backend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ levelId: string }> },
) {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;

  try {
    const { levelId } = await context.params;
    const parentId = req.nextUrl.searchParams.get("parent_id") ?? undefined;
    const client = getBackendClient();
    const options = await client.getGeoOptions(levelId, parentId, extractBackendContext(req));
    return NextResponse.json(z.array(GeoOptionSchema).parse(options));
  } catch (err) {
    return errorJsonResponse(err);
  }
}
