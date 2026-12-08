import { NextResponse, type NextRequest } from "next/server";
import { errorJsonResponse, verifySameOriginMutation } from "@/server/backend";
import { requireOfficialSession } from "@/server/officialAuth";
import { verifyVisualIncident } from "@/server/officialPortal";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const blocked = verifySameOriginMutation(req);
    if (blocked) return blocked;
    requireOfficialSession(req);
    const decision = req.nextUrl.searchParams.get("decision");
    if (decision !== "verified" && decision !== "dismissed" && decision !== "resolved") return NextResponse.json({}, { status: 422 });
    return NextResponse.json(await verifyVisualIncident((await params).id, decision));
  } catch (err) { return errorJsonResponse(err); }
}
