import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { PortalConfigSchema } from "@/core/api/schemas";
import { evaluateDemoGuard } from "@/core/config/env";
import {
  checkDemoGuardResponse,
  errorJsonResponse,
  extractBackendContext,
  getBackendClient,
  verifySameOriginMutation,
} from "@/server/backend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;

  const csrfBlocked = verifySameOriginMutation(req);
  if (csrfBlocked) return csrfBlocked;

  const guard = evaluateDemoGuard();
  if (!guard.inspectorEnabled || guard.backendMode !== "mock") {
    return NextResponse.json(
      { code: "NOT_FOUND", message_key: "errors.notFound" },
      { status: 404 },
    );
  }

  try {
    const client = getBackendClient();
    if (!client.setMockCartridge) {
      return NextResponse.json(
        { code: "NOT_FOUND", message_key: "errors.notFound" },
        { status: 404 },
      );
    }
    const body = z.object({ cartridgeId: z.string() }).parse(await req.json());
    const config = await client.setMockCartridge(body.cartridgeId, extractBackendContext(req));
    return NextResponse.json(PortalConfigSchema.parse(config));
  } catch (err) {
    return errorJsonResponse(err);
  }
}
