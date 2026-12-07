import { NextResponse, type NextRequest } from "next/server";
import {
  checkDemoGuardResponse,
  errorJsonResponse,
  verifySameOriginMutation,
} from "@/server/backend";
import { requireOfficialSession } from "@/server/officialAuth";
import {
  OfficialManualTriageSchema,
  submitOfficialManualTriage,
} from "@/server/officialPortal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ threadId: string }> },
) {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;
  const csrf = verifySameOriginMutation(req);
  if (csrf) return csrf;

  try {
    const session = requireOfficialSession(req);
    const { threadId } = await context.params;
    const raw = await req.json();
    const parsed = OfficialManualTriageSchema.parse({
      ...(typeof raw === "object" && raw !== null ? raw : {}),
      operator_id: session.operator_id,
    });
    const result = await submitOfficialManualTriage(threadId, parsed);
    return NextResponse.json(result);
  } catch (err) {
    return errorJsonResponse(err);
  }
}
