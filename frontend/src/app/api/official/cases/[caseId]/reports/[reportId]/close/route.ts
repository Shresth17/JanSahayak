import { z } from "zod";
import { NextResponse, type NextRequest } from "next/server";
import { checkDemoGuardResponse, errorJsonResponse, verifySameOriginMutation } from "@/server/backend";
import { requireOfficialSession } from "@/server/officialAuth";
import { updateOfficialReportReview } from "@/server/officialPortal";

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
    const raw = await req.text();
    const body = z.object({ resolution_notes: z.string().trim().min(5).max(1500).optional() }).parse(raw ? JSON.parse(raw) : {});
    return NextResponse.json(await updateOfficialReportReview(caseId, reportId, session, "close", body.resolution_notes));
  } catch (error) {
    return errorJsonResponse(error);
  }
}
