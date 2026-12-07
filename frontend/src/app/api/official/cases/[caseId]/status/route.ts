import { NextResponse, type NextRequest } from "next/server";
import {
  checkDemoGuardResponse,
  errorJsonResponse,
  verifySameOriginMutation,
} from "@/server/backend";
import { requireOfficialSession } from "@/server/officialAuth";
import {
  OfficialCaseStatusPatchSchema,
  updateOfficialCaseStatus,
} from "@/server/officialPortal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ caseId: string }> },
) {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;
  const csrf = verifySameOriginMutation(req);
  if (csrf) return csrf;

  try {
    const session = requireOfficialSession(req);
    const { caseId } = await context.params;
    const raw = await req.json();
    const parsed = OfficialCaseStatusPatchSchema.parse({
      ...(typeof raw === "object" && raw !== null ? raw : {}),
      operator_id: session.operator_id,
      actor_role: session.role,
    });
    const result = await updateOfficialCaseStatus(caseId, parsed);
    return NextResponse.json(result);
  } catch (err) {
    return errorJsonResponse(err);
  }
}
