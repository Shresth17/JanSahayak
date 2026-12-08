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
    const group = req.nextUrl.searchParams.get("case_group");
    const caseGroup = group === "active" || group === "resolved" ? group : undefined;
    const status = req.nextUrl.searchParams.get("status") ?? undefined;
    const requestedPage = Number(req.nextUrl.searchParams.get("page") ?? 1);
    const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const search = req.nextUrl.searchParams.get("search")?.trim();
    const rawDays = Number(req.nextUrl.searchParams.get("simulate_days") ?? "0");
    const simulateDays = Number.isFinite(rawDays) && rawDays > 0 ? Math.min(365, Math.floor(rawDays)) : 0;
    const scopedDept =
      session.role === "DEPARTMENT_OFFICER"
        ? session.department
        : requestedDept && requestedDept !== "all"
          ? requestedDept
          : undefined;
    const data = await getOfficialOverview({ department: scopedDept, caseGroup, status, simulateDays, page, search });
    return NextResponse.json(data);
  } catch (err) {
    return errorJsonResponse(err);
  }
}
