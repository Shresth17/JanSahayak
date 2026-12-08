import { NextResponse, type NextRequest } from "next/server";
import { checkDemoGuardResponse, errorJsonResponse, verifySameOriginMutation } from "@/server/backend";
import { requireOfficialSession } from "@/server/officialAuth";
import { closeOfficialCaseReport } from "@/server/officialPortal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, context: { params: Promise<{ caseId: string; reportId: string }> }) {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;
  const csrf = verifySameOriginMutation(req);
  if (csrf) return csrf;
  try {
    const session = requireOfficialSession(req);
    const { caseId, reportId } = await context.params;
    return NextResponse.json(await closeOfficialCaseReport(caseId, reportId, session));
  } catch (error) {
    return errorJsonResponse(error);
  }
}
