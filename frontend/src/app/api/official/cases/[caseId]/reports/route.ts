import { NextResponse, type NextRequest } from "next/server";
import { checkDemoGuardResponse, errorJsonResponse } from "@/server/backend";
import { requireOfficialSession } from "@/server/officialAuth";
import { getOfficialCaseReports } from "@/server/officialPortal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, context: { params: Promise<{ caseId: string }> }) {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;
  try {
    const session = requireOfficialSession(req);
    const { caseId } = await context.params;
    return NextResponse.json(await getOfficialCaseReports(caseId, session));
  } catch (error) {
    return errorJsonResponse(error);
  }
}
