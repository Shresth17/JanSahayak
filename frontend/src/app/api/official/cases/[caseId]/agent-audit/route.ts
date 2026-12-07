import { NextResponse, type NextRequest } from "next/server";
import {
  checkDemoGuardResponse,
  errorJsonResponse,
  verifySameOriginMutation,
} from "@/server/backend";
import { requireOfficialSession } from "@/server/officialAuth";
import { runAgentCaseAudit } from "@/server/officialPortal";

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
    const result = await runAgentCaseAudit(caseId, session.operator_id);
    return NextResponse.json(result);
  } catch (err) {
    return errorJsonResponse(err);
  }
}
