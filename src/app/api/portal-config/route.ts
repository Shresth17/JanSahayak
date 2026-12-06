import { NextResponse, type NextRequest } from "next/server";
import { PortalConfigSchema } from "@/core/api/schemas";
import {
  checkDemoGuardResponse,
  errorJsonResponse,
  extractBackendContext,
  getBackendClient,
} from "@/server/backend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;

  try {
    const client = getBackendClient();
    const config = await client.getPortalConfig(extractBackendContext(req));
    return NextResponse.json(PortalConfigSchema.parse(config));
  } catch (err) {
    return errorJsonResponse(err);
  }
}
