import { NextResponse, type NextRequest } from "next/server";
import { InspectorSnapshotSchema } from "@/core/api/schemas";
import { evaluateDemoGuard } from "@/core/config/env";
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

  const guard = evaluateDemoGuard();
  if (!guard.inspectorEnabled || guard.backendMode !== "mock") {
    return NextResponse.json(
      { code: "NOT_FOUND", message_key: "errors.notFound" },
      { status: 404 },
    );
  }

  try {
    const client = getBackendClient();
    if (!client.getInspectorSnapshot) {
      return NextResponse.json(
        { code: "NOT_FOUND", message_key: "errors.notFound" },
        { status: 404 },
      );
    }
    const reveal = req.nextUrl.searchParams.get("reveal") === "1";
    const snapshot = await client.getInspectorSnapshot(reveal, extractBackendContext(req));
    return NextResponse.json(InspectorSnapshotSchema.parse(snapshot));
  } catch (err) {
    return errorJsonResponse(err);
  }
}
