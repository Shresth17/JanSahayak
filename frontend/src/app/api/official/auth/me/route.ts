import { NextResponse, type NextRequest } from "next/server";
import { checkDemoGuardResponse, errorJsonResponse } from "@/server/backend";
import { requireOfficialSession } from "@/server/officialAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;

  try {
    const session = requireOfficialSession(req);
    return NextResponse.json({
      operator_id: session.operator_id,
      department: session.department,
      role: session.role,
    });
  } catch (err) {
    return errorJsonResponse(err);
  }
}
