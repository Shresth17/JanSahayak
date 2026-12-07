import { NextResponse, type NextRequest } from "next/server";
import { checkDemoGuardResponse, errorJsonResponse } from "@/server/backend";
import { requireOfficialSession } from "@/server/officialAuth";
import { getOfficialOverview } from "@/server/officialPortal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;

  try {
    const session = requireOfficialSession(req);
    const requestedDept = req.nextUrl.searchParams.get("department") ?? undefined;
    const status = req.nextUrl.searchParams.get("status") ?? undefined;
    const scopedDept = session.department !== "ALL" ? session.department : requestedDept;
    const data = await getOfficialOverview({ department: scopedDept, status });
    return NextResponse.json(data);
  } catch (err) {
    return errorJsonResponse(err);
  }
}
