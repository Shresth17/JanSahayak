import { NextResponse, type NextRequest } from "next/server";
import { checkDemoGuardResponse, errorJsonResponse } from "@/server/backend";
import { requireOfficialSession } from "@/server/officialAuth";
import { getOfficialCaseDetail } from "@/server/officialPortal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, context: { params: Promise<{ caseId: string }> }) {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;
  try {
    const session = requireOfficialSession(req);
    const { caseId } = await context.params;
    const days = Number(req.nextUrl.searchParams.get("simulate_days"));
    const simulateDays = Number.isFinite(days) ? Math.max(0, Math.min(365, Math.floor(days))) : 0;
    return NextResponse.json(await getOfficialCaseDetail(caseId, session, simulateDays));
  } catch (error) {
    return errorJsonResponse(error);
  }
}
